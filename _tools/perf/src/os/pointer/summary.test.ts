import { type Report, summarize, table } from "./summary.js";

test("a time is one some try took, and a miss is counted and never timed", () => {
    const tries = [...Array.from({ length: 19 }, (_, at) => at + 1), 400, { missed: "nothing was clicked" }];
    expect(summarize(tries)).toEqual({ runs: 21, failures: 1, p50: 10, p95: 19, max: 400, misses: ["nothing was clicked"] });
});

test("where every try missed there is no time, and only the first misses are kept", () => {
    const missed = Array.from({ length: 5 }, (_, at) => ({ missed: `try ${at}` }));
    expect(summarize(missed)).toEqual({ runs: 5, failures: 5, misses: ["try 0", "try 1", "try 2"] });
});

test("two runs stand beside each other, with what only one of them has", () => {
    const report = (label: string, results: Report["results"]): Report => ({ label, where: {}, results });
    const before = report("before", { click: summarize([1]), pinch: { runs: 0, failures: 0, notOffered: "no pinch" } });
    const after = report("after", { click: summarize([2, { missed: "x" }]), pinch: summarize([3]), tap: summarize([4]) });
    expect(table(after, before, { click: "pressed" }).split("\n")).toEqual([
        "| Operation | p50 ms, before | p95 ms, before | runs, before | failures, before | p50 ms, after | p95 ms, after | runs, after | failures, after | Done when |",
        "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |",
        "| click | 1.00 | 1.00 | 1 | 0 | 2.00 | 2.00 | 2 | 1 | pressed |",
        "| pinch | not offered |  |  |  | 3.00 | 3.00 | 1 | 0 |  |",
        "| tap |  |  |  |  | 4.00 | 4.00 | 1 | 0 |  |",
    ]);
});
