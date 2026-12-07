import { type Logger, pino } from "pino";
import { createPerfTracker, SUMMARY_MS } from "./perf.js";
import { rollupRowSchema } from "./rollups/perf-rollup.js";

// Captures lines instead of writing them, so a test can assert which sink got a line. Explicit `Logger` type works
// around pino's widened return under exactOptionalPropertyTypes.
const capturing = (): { logger: Logger; lines: Record<string, unknown>[] } => {
    const lines: Record<string, unknown>[] = [];
    const logger: Logger = pino({ level: "debug", messageKey: "message" }, { write: (line: string) => lines.push(JSON.parse(line)) });
    return { logger, lines };
};

test("a slow span goes to the perf sink and never to the main log", () => {
    const main = capturing();
    const perf = capturing();
    const tracker = createPerfTracker(main.logger, perf.logger);

    // git.run's floor is 200ms; 500 is comfortably past it.
    tracker.record("git.run", 500, { repo: "intentic" });
    tracker.stop();

    expect(perf.lines).toHaveLength(1);
    expect(perf.lines[0]).toMatchObject({ level: 40, perf: "git.run", ms: 500, repo: "intentic", message: "slow git.run" });
    expect(main.lines).toEqual([]);
});

test("a slow span carries the machine's load, so slow-because-busy is separable from slow-because-broken", () => {
    const perf = capturing();
    const tracker = createPerfTracker(capturing().logger, perf.logger);

    tracker.record("git.run", 500, {});
    tracker.stop();

    // Value depends on the host; only presence and type are ours to assert.
    expect(typeof perf.lines[0]?.["load1"]).toBe("number");
});

test("a slow span says whether this is the first time or the four-hundredth", () => {
    const perf = capturing();
    const tracker = createPerfTracker(capturing().logger, perf.logger);

    tracker.record("git.run", 500, {});
    tracker.record("git.run", 10, {});
    tracker.record("git.run", 500, {});
    tracker.stop();

    // `seen` counts every span, `slowSeen` only the slow ones.
    expect(perf.lines.map((line) => [line["seen"], line["slowSeen"]])).toEqual([
        [1, 1],
        [3, 2],
    ]);
});

test("a span under its floor never reaches the perf sink, and traces to the main log at debug", () => {
    const main = capturing();
    const perf = capturing();
    const tracker = createPerfTracker(main.logger, perf.logger);

    // Well under git.run's 200ms floor.
    tracker.record("git.run", 5, { repo: "intentic" });
    tracker.stop();

    expect(perf.lines).toEqual([]);
    expect(main.lines).toMatchObject([{ level: 20, perf: "git.run", ms: 5 }]);
});

test("with no perf sink the slow lines fall back to the main log rather than being lost", () => {
    const main = capturing();
    const tracker = createPerfTracker(main.logger);

    tracker.record("git.run", 500, {});
    tracker.stop();

    expect(main.lines).toMatchObject([{ level: 40, perf: "git.run", message: "slow git.run" }]);
});

// In daemon.log the table was a third of the bytes, and the conversation ids in its `worst` rows matched every grep for
// one conversation.
test("the ranked summary goes to the perf sink beside the slow spans, never to the main log", () => {
    jest.useFakeTimers();
    const main = capturing();
    const perf = capturing();
    const tracker = createPerfTracker(main.logger, perf.logger);

    tracker.record("git.run", 500, {});
    jest.advanceTimersByTime(SUMMARY_MS);
    tracker.stop();
    jest.useRealTimers();

    const summary = perf.lines.find((line) => line["perfSummary"] !== undefined);
    expect(summary).toMatchObject({ level: 30, everyMs: SUMMARY_MS });
    expect(summary?.["perfSummary"]).toMatchObject([{ op: "git.run", count: 1, slow: 1 }]);
    expect(main.lines.every((line) => line["perfSummary"] === undefined)).toBe(true);
});

// An idle daemon used to wake every ten minutes only to find nothing measured; now nothing is armed until something is.
test("an idle tracker arms no summary timer, and the first measurement arms one", () => {
    jest.useFakeTimers();
    try {
        const perf = capturing();
        const tracker = createPerfTracker(capturing().logger, perf.logger);
        expect(jest.getTimerCount()).toBe(0);
        tracker.record("git.run", 5, {});
        tracker.record("git.run", 5, {});
        expect(jest.getTimerCount()).toBe(1);
        jest.advanceTimersByTime(SUMMARY_MS);
        expect(perf.lines.filter((line) => line["perfSummary"] !== undefined)).toHaveLength(1);
        expect(jest.getTimerCount()).toBe(0);
        void tracker.stop();
    } finally {
        jest.useRealTimers();
    }
});

// `windowMs` used to sit beside totals that ran from boot, reading as a ten-minute window it never was.
test("the summary says its totals run from the daemon's start, and how much of each is new since the last one", () => {
    jest.useFakeTimers();
    const perf = capturing();
    const tracker = createPerfTracker(capturing().logger, perf.logger);

    tracker.record("git.run", 5, {});
    tracker.record("git.run", 5, {});
    jest.advanceTimersByTime(SUMMARY_MS);
    tracker.record("git.run", 5, {});
    jest.advanceTimersByTime(SUMMARY_MS);
    tracker.stop();
    jest.useRealTimers();

    const summaries = perf.lines.filter((line) => line["perfSummary"] !== undefined);
    expect(summaries.map((line) => line["perfSummary"])).toMatchObject([[{ count: 2, recent: 2 }], [{ count: 3, recent: 1 }]]);
    expect(Number.isNaN(Date.parse(String(summaries[0]?.["since"])))).toBe(false);
    expect(summaries[0]).not.toHaveProperty("windowMs");
});

test("a wait op is printed beside the work it explains, however far down the ranking it falls", () => {
    jest.useFakeTimers();
    const perf = capturing();
    const tracker = createPerfTracker(capturing().logger, perf.logger);

    // A wait's total is small by construction, so it can rank below the op it explains; git.lock.hold/git.lock.wait
    // test that pairing.
    tracker.record("git.lock.hold", 4_000, {});
    tracker.record("git.run", 3_000, {});
    // 20 fillers, each outranking both waits, so the top twelve fills without them.
    for (let index = 0; index < 20; index += 1) {
        tracker.record(`filler.${index}`, 100, {});
    }
    tracker.record("git.lock.wait", 1, {});
    tracker.record("git.run.wait", 1, {});
    jest.advanceTimersByTime(SUMMARY_MS);
    tracker.stop();
    jest.useRealTimers();

    const rows = perf.lines.find((line) => line["perfSummary"] !== undefined)?.["perfSummary"] as { op: string }[];
    const ops = rows.map((row) => row.op);
    // Both pairing spellings: `X.hold` → `X.wait`; anything else → `<itself>.wait`.
    expect(ops).toContain("git.lock.wait");
    expect(ops).toContain("git.run.wait");
    // The waits appear because their work op made the cut, not on their own rank.
    expect(ops.slice(0, 12)).toEqual(["git.lock.hold", "git.run", ...Array.from({ length: 10 }, (_, index) => `filler.${index}`)]);
});

test("track records a failed span and rethrows the error untouched", async () => {
    const perf = capturing();
    const tracker = createPerfTracker(capturing().logger, perf.logger);
    const boom = new Error("git died");

    await expect(
        tracker.track("git.run", { repo: "intentic" }, () => {
            throw boom;
        }),
    ).rejects.toBe(boom);

    expect(tracker.ranked()).toMatchObject([{ op: "git.run", count: 1, failed: 1 }]);
    tracker.stop();
});

// perf.jsonl sees only the slow ones; the rollups are where the distribution of every span is kept.
test("every span, slow or not, reaches the rollups, and stopping writes the window counted so far", async () => {
    const perf = capturing();
    const written: string[] = [];
    const tracker = createPerfTracker(capturing().logger, perf.logger, async (text) => void written.push(text));

    tracker.record("git.run", 5, { git: "status --porcelain" });
    tracker.record("git.run", 500, { git: "status --porcelain" });
    tracker.record("http.request", 40, { method: "GET", path: "/agents/keen-pine-tkjf/diff", status: 200 });
    await tracker.stop();

    expect(perf.lines).toHaveLength(1);
    const rows = written.join("").trim().split("\n").map((line) => rollupRowSchema.parse(JSON.parse(line)));
    expect(rows.map((row) => [row.op, row.subject, row.count, row.minMs, row.maxMs])).toEqual([
        ["git.run", "status", 2, 5, 500],
        ["http.request", "GET /agents/:id/diff", 1, 40, 40],
    ]);
});

// The stall watchdog names what the daemon was doing: what still runs, and what ended inside the window it asks about.
test("during names the spans running now and those that ended since, longest first", async () => {
    const tracker = createPerfTracker(capturing().logger, capturing().logger);
    const before = Date.now();
    tracker.record("git.scan", 50, { repo: "old" });
    const since = Date.now() + 1;
    let release = (): void => {};
    const running = tracker.track("http.request", { path: "/agents/archived" }, () => new Promise<void>((resolve) => (release = resolve)));
    jest.setSystemTime(since + 10);
    tracker.record("git.run", 2_000, { repo: "intentic" });
    tracker.record("events.frame", 5, {});

    expect(tracker.during(since).map((span) => [span.op, span.endedAt === undefined])).toEqual([
        ["git.run", false],
        ["http.request", true],
        ["events.frame", false],
    ]);
    expect(tracker.during(before, 1)).toHaveLength(1);
    release();
    await running;
    jest.useRealTimers();
    expect(tracker.during(since).some((span) => span.endedAt === undefined)).toBe(false);
    await tracker.stop();
});
