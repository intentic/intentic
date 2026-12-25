import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { overviewCard, resultCard, resultPage, shareableResults, standing } from "@intentic/site-content/benchmarks";
import { BENCH_CARD } from "../../../scripts/og-bench.mjs";
import { benchFigures, median } from "./figures";

// The receipts themselves, read the way receipts.ts reads them at build.
const RESULTS = join(import.meta.dir, "../../../../../_sandbox/sandbox/bench/ademark/results");
const receipts = readdirSync(RESULTS, { recursive: true, encoding: "utf8" }).filter((path) => /\.jsonl?$/u.test(path));
const figures = benchFigures(Object.fromEntries(receipts.map((path) => [path, readFileSync(join(RESULTS, path), "utf8")])));

test("a median is the middle run, or the mean of the middle two", () => {
    expect([median([3, 1, 2]), median([4, 1, 3, 2])]).toEqual([2, 2.5]);
});

// The range between two paired versions decides how a place is worded: never the best when it may be the second.
test.each([
    [1, 1, "the cheapest of 14"],
    [1, 2, "level with Paseo for the cheapest of 14"],
    [2, 2, "the second cheapest of 14"],
    [2, 3, "the 2–3 cheapest of 14"],
])("a place from %i to %i is worded as %s", (bestRank, worstRank, words) => {
    const { field } = figures.hello;
    expect(standing({ ...field, of: 14, leader: { ...field.leader, name: "Paseo" }, bestRank, worstRank }, "cheapest")).toBe(words);
});

test("a result's page says so where intentic is behind on the orchestrated build", () => {
    const { oursMedian, claudeCodeMedian } = figures.c1;
    const build = (minutes: number) => resultPage({ ...figures, c1: { ...figures.c1, oursMedian: { ...oursMedian, minutes } } }, "hello-tax").more.tiles.at(-1);
    expect(build(claudeCodeMedian.minutes * 1.28)).toMatchObject({ behind: true, figure: { value: 28, suffix: "%" } });
    expect(build(claudeCodeMedian.minutes / 2)).toMatchObject({ behind: false, figure: { value: 50, suffix: "%" } });
});

test("every social card parses as the card script reads it, its longest bar full", () => {
    const cards = shareableResults(figures).map((result) => resultCard(result, "1 December 2026"));
    expect(cards.map((card) => Math.max(...card.chart.bars.map((bar) => bar.share)))).toEqual(cards.map(() => 1));
    for (const card of [...cards, overviewCard(figures, "1 December 2026")]) {
        expect(BENCH_CARD.parse(JSON.parse(JSON.stringify(card)))).toEqual(card);
    }
});
