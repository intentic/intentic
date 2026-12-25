import { readFileSync } from "node:fs";
import { type Budget, type BudgetsInput, compareTable, judge, parseBudgets } from "./compare.js";
import type { RunFile, RunResult } from "./results.js";

const empty = { n: 0, p50: null, p99: null, mean: null, max: null };
const runOf = (overrides: Partial<RunResult> = {}): RunResult => ({
    pipeline: "castd",
    workload: "anim",
    link: "direct",
    seconds: 12,
    picture: { width: 1280, height: 880 },
    encoderCores: 0.21,
    xvfbCores: 0.02,
    chromiumCores: 0.5,
    framesPerSec: 30,
    uniqueFps: { mean: 29.5, min: 28, p10: 28 },
    mbps: 1.4,
    latencyMs: { ...empty, p50: 45 },
    displayMs: empty,
    pipelineMs: empty,
    stalls: 0,
    maxGapMs: 40,
    keyMs: empty,
    keyInputMs: empty,
    pasteMs: empty,
    inputMissed: 0,
    markerErrors: 0,
    decodeErrors: 0,
    keyframes: 1,
    ...overrides,
});

const budget = (overrides: object = {}): Budget[] =>
    parseBudgets({ budgets: [{ id: "b", claim: "c", workload: "anim", link: "direct", metric: "latencyMs.p50", max: 45, ...overrides }] });

it("reads the package's own budgets, and refuses one that would quietly judge nothing", () => {
    // SAFETY: the file is this package's own, and parseBudgets checks every field the judging reads.
    const file = JSON.parse(readFileSync(new URL("../budgets.json", import.meta.url), "utf8")) as BudgetsInput;
    expect(parseBudgets(file)).toHaveLength(file.budgets?.length ?? 0);
    expect(() => budget({ metric: "latency.p50" })).toThrow("budget b names no metric");
    expect(() => budget({ min: 1 })).toThrow("budget b must set exactly one of max and min");
    expect(() => budget({ max: undefined })).toThrow("budget b must set exactly one of max and min");
});

it.each<[what: string, run: Partial<RunResult>, budget: object, pass: (boolean | null)[]]>([
    ["at a max", {}, {}, [true]],
    ["past a max", {}, { max: 44.9 }, [false]],
    ["at a min", {}, { metric: "uniqueFps.mean", max: undefined, min: 29.5 }, [true]],
    ["under a min", {}, { metric: "uniqueFps.mean", max: undefined, min: 29.6 }, [false]],
    ["with no reading", { latencyMs: empty }, {}, [null]],
    ["of another workload", { workload: "scroll" }, {}, []],
    ["over another link", { link: "10mbit-40ms" }, {}, []],
    ["over any link, for *", { link: "10mbit-40ms" }, { link: "*" }, [true]],
    ["within a max that adds the link's round trip", { link: "10mbit-40ms" }, { link: "*", max: 5, plusRtt: true }, [true]],
    ["past a max that does not", { link: "10mbit-40ms" }, { link: "*", max: 5 }, [false]],
])("judges a run %s", (_what, run, over, pass) => {
    expect(judge([runOf(run)], budget(over)).map((verdict) => verdict.pass)).toEqual(pass);
});

it("sets a run beside the baseline's of the same workload and link, whatever its pipeline", () => {
    const fileOf = (run: Partial<RunResult>): RunFile => ({
        recordedAt: "2026-11-19T00:00:00.000Z",
        host: { cpu: "test", cores: 16, kernel: "6.18", chromium: "156", ffmpeg: "7.1" },
        load: { before: [1, 1, 1], after: [1, 1, 1] },
        settings: { seconds: 12, warmupSeconds: 3, queueMs: 200, size: "1280x880", stage: "window" },
        runs: [runOf({ workload: "still", ...run })],
    });
    const table = compareTable(fileOf({ encoderCores: 0.11, framesPerSec: 60, mbps: 0 }), fileOf({ pipeline: "legacy", mbps: 0, xvfbCores: null }));
    expect(table.split("\n").slice(2).map((line) => line.split(/ {2,}/u).slice(2))).toEqual([
        ["encoder cores", "0.11", "0.21", "-48%"],
        ["Xvfb cores", "0.02", "—"],
        ["frames/s on the wire", "60", "30", "+100%"],
        ["Mbit/s", "0", "0", "0%"],
    ]);
});
