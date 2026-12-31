import { covers, spansOf } from "./coverage.ts";

const REPORT = [
    "SF:src/a.ts",
    "DA:2,1",
    "DA:3,4",
    "DA:6,0",
    "DA:9,2",
    "end_of_record",
    "SF:src/never.ts",
    "DA:1,0",
    "end_of_record",
    "SF:src/b.vue",
    "DA:40,0",
    "end_of_record",
    "SF:node_modules/x.js",
    "DA:1,1",
    "end_of_record",
].join("\n");

test("a line nothing is reported for goes with the one before it, and a component counts whole", () => {
    const lines = spansOf(REPORT, (path) => (path.startsWith("node_modules") ? undefined : `p/${path}`));
    expect(Object.keys(lines)).toEqual(["p/src/a.ts", "p/src/b.vue"]);
    const mapped = { file: "a.test.ts", key: "", ms: 0, slowestMs: 0, peakBytes: 0, cases: {}, unfit: [], lines };
    expect([1, 2, 5, 6, 8, 9, 50].map((line) => covers(mapped, "p/src/a.ts", line))).toEqual([false, true, true, false, false, true, true]);
    expect(covers(mapped, "p/src/b.vue", 3)).toBe(true);
});
