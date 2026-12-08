import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { benchmarksPage, measuredBand, overviewCard, resultCard, resultPage, shareableResults, standing } from "@intentic/site-content/benchmarks";
import { BENCH_CARD } from "../../../scripts/og-bench.mjs";
import { BENCH_RUNS, benchFigures, median } from "./figures";

// The receipts themselves, read the way receipts.ts reads them at build: every figure below comes from them.
const RESULTS = join(import.meta.dir, "../../../../../_sandbox/sandbox/bench/ademark/results");
const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        return statSync(path).isDirectory() ? walk(path) : [path];
    });
const files = Object.fromEntries(
    walk(RESULTS)
        .filter((path) => /\.(jsonl|json)$/u.test(path))
        .map((path) => [relative(RESULTS, path), readFileSync(path, "utf8")]),
);
const figures = benchFigures(files);

describe("benchmark figures", () => {
    test("a median is the middle run, or the mean of the middle two", () => {
        expect(median([3, 1, 2])).toBe(2);
        expect(median([4, 1, 3, 2])).toBe(2.5);
    });

    test("intentic and Claude Code are paired on the same Claude Code version", () => {
        expect(figures.claudeCode).toEqual({ version: "2.1.332", controlVersion: "2.1.303" });
        expect(figures.hello.tokens.oursRuns).toHaveLength(3);
        expect(figures.hello.tokens.claudeCodeRuns).toHaveLength(3);
    });

    test("the Hello Tax is the receipts' medians, on ADEMark's scale", () => {
        expect(figures.hello.tokens.ours).toBe(19_907);
        expect(figures.hello.tokens.claudeCode).toBe(34_562);
        expect(figures.hello.tokens.ratio).toBeCloseTo(0.576, 3);
        // 0.576 × ADEMark's Bare CLI (38,226), and the same against 2.1.303 for the range.
        expect(figures.hello.field.ours.value).toBeCloseTo(22_017, 0);
        expect(figures.hello.field.ours.high).toBeCloseTo(23_532, 0);
        expect(figures.hello.field.leader.name).toBe("Paseo");
    });

    test("ranks count ADEs only, and the range decides how a place is worded", () => {
        expect(figures.hello.field.of).toBe(14);
        expect([figures.hello.field.bestRank, figures.hello.field.worstRank]).toEqual([1, 2]);
        expect(standing(figures.hello.field, "fewest tokens")).toBe("level with Paseo for the fewest tokens of 14");
        expect(standing(figures.hello.field, "fewest tokens", false)).toBe("level with Paseo for the fewest tokens");
        expect(standing(figures.real.field, "fewest")).toBe("the second fewest of 14");
        expect(standing(figures.real.usdField, "cheapest")).toBe("the cheapest of 14");
    });

    test("every orchestrated build passed all five groups, and every run is counted", () => {
        expect(figures.c1.ours).toHaveLength(3);
        expect(figures.c1.claudeCode).toHaveLength(8);
        expect([...figures.c1.ours, ...figures.c1.claudeCode].every((run) => run.passed === 5)).toBe(true);
        expect(figures.c1.oursMedian.minutes).toBeCloseTo(3.81, 2);
        expect(figures.c1.claudeCodeMedian.minutes).toBeCloseTo(5.57, 1);
        expect(figures.c1.oursMedian.usd).toBeCloseTo(2.01, 2);
    });

    test("the build is named, and its experiment settings are read off its manifest", () => {
        expect(figures.build).toMatchObject({ label: "main at 13b1cb5", after: "1.436.0", experiments: true });
        expect(figures.build.measured).toEqual({ from: "2026-11-30", to: "2026-12-08" });
        expect(figures.agentsMd).toEqual({ obeyed: 6, of: 6 });
    });

    test("the published release still answers for itself", () => {
        expect(figures.release.label).toBe("1.436.0");
        // From the run with the container's volumes: the first run's intentic arm missed the prompt cache on every chat.
        expect(figures.release.hello.ratio).toBeCloseTo(0.98, 2);
        expect(figures.release.realUsd.ours).toBeCloseTo(0.0854, 4);
    });

    test("the copy quotes the computed figures", () => {
        const band = measuredBand(figures);
        expect(band.stats.map((stat) => stat.value)).toEqual([42, 50]);
        const page = benchmarksPage(figures, { measured: "30 November 2026 to 1 December 2026", published: "12 November 2026" });
        expect(page.hello.heading).toBe("A “hi”: level with Paseo for the fewest tokens.");
        expect(page.method.rows.some((row) => row.label === "Experiments")).toBe(true);
    });

    test("each shareable result has an address of its own, and its claim is phrased from the figures", () => {
        const results = shareableResults(figures);
        expect(results.map((result) => result.path)).toEqual([
            "/benchmarks/ademark/hello-tax/",
            "/benchmarks/ademark/real-prompt/",
            "/benchmarks/ademark/cost/",
        ]);
        expect(results.map((result) => `${result.figure.value}${result.figure.suffix} ${result.claim}`)).toEqual([
            "42% fewer tokens than Claude Code for a “hi”.",
            "56% fewer tokens than Claude Code on a real prompt.",
            "50% cheaper than Claude Code per real prompt.",
        ]);
        expect(results.map((result) => result.placing)).toEqual([
            "Among the 13 ADEs ADEMark measured: level with Paseo for the fewest.",
            "Among the 13 ADEs ADEMark measured: the second fewest.",
            "Among the 13 ADEs ADEMark measured: the cheapest.",
        ]);
    });

    test("a result's page keeps the orchestrated build in view, marked only when intentic is behind on it", () => {
        const page = resultPage(figures, "hello-tax");
        expect(page.more.tiles.map((tile) => tile.eyebrow)).toEqual(["B3 · Real prompt", "B3 · Cost", "C1 · Orchestrated build"]);
        expect(page.more.tiles.at(-1)).toMatchObject({ behind: false, claim: "faster than Claude Code on an orchestrated build.", href: "/benchmarks/#build" });
        const slower = { ...figures, c1: { ...figures.c1, oursMedian: { ...figures.c1.oursMedian, minutes: figures.c1.claudeCodeMedian.minutes * 1.28 } } };
        expect(resultPage(slower, "hello-tax").more.tiles.at(-1)).toMatchObject({ behind: true, figure: { value: 28, suffix: "%" } });
    });

    test("the social cards carry the page's figures and parse as the card script reads them", () => {
        const cost = shareableResults(figures).find((result) => result.id === "cost")!;
        const card = resultCard(cost, "1 December 2026");
        expect(card.chart.bars[0]).toMatchObject({ name: "intentic", value: "$0.104", kind: "ours" });
        expect(Math.max(...card.chart.bars.map((bar) => bar.share))).toBe(1);
        expect(card.chart.ref).toBeCloseTo(0.21 / 0.287, 2);
        expect(card.signature.url).toBe("intentic.dev/benchmarks/ademark/cost/");
        expect(BENCH_CARD.parse(JSON.parse(JSON.stringify(card)))).toEqual(card);
        expect(overviewCard(figures, "1 December 2026").figures.map((figure) => figure.value)).toEqual(["42%", "56%", "50%"]);
        expect(() => BENCH_CARD.parse({ kind: "bench" })).toThrow();
    });

    test("the runs the pages quote are all in the receipts", () => {
        for (const run of [BENCH_RUNS.tokens, BENCH_RUNS.build, BENCH_RUNS.paired, BENCH_RUNS.release, ...BENCH_RUNS.claudeCodeBuilds]) {
            expect(Object.keys(files)).toContain(`runs/${run}/rows.jsonl`);
        }
    });
});
