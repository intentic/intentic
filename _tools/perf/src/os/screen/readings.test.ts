import { expect, test } from "bun:test";
import { percentile, readingOf, tableOf } from "./readings.js";

const run = (ms: number, failed?: string) => ({ ms, bytes: 2048, tokens: 10, failed });

test("a percentile is one of the values, by the nearest rank", () => {
    const values = Array.from({ length: 100 }, (_, at) => 100 - at);
    expect([percentile(values, 0.5), percentile(values, 0.95), percentile([7], 0.95), percentile([], 0.5)]).toEqual([50, 95, 7, 0]);
});

test("a run that failed is counted and not timed", () => {
    const reading = readingOf([run(10), run(1, "nothing came"), run(20), run(30)]);
    expect(reading).toMatchObject({ runs: 4, failures: 1, p50: 20, p95: 30, why: "nothing came" });
});

test("an operation that was not there before says so instead of a time", () => {
    const now = { look: readingOf([run(10)]), wait: readingOf([run(5)]) };
    const table = tableOf(now, { look: readingOf([run(40)]) }).split("\n");
    expect(table[1]?.split(/\s{2,}/).slice(0, 4)).toEqual(["look", "40", "40", "10"]);
    expect(table[2]?.split(/\s{2,}/).slice(0, 4)).toEqual(["wait", "-", "-", "5"]);
});
