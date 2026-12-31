import type { Fault } from "./faults.ts";
import type { Measured, Tried } from "./measure.ts";
import { type Past, type Verdict, verdictsOf } from "./verdicts.ts";

const fault = (line: number): Fault => ({ path: "p/src/a.ts", start: line, end: line, text: "", line, kind: "k", was: "w", id: String(line) });
const tried = (...noticed: readonly string[][]): Tried[] =>
    noticed.map((by, index) => ({ fault: fault(index), state: "tried", noticed: by, asked: 1, covering: 1 }));
const tests = (...files: readonly { file: string; own: boolean; cases: Record<string, number> }[]): Measured["tests"] =>
    files.map((each) => ({ ...each, key: each.file, ms: 10, slowestMs: 1, peakBytes: 0, unfit: [], lines: { "p/src/a.ts": [1, 9] } }));

const judged = (measured: Measured, options: { past?: Map<string, Past>; reaches?: boolean; open?: boolean } = {}): Record<string, Verdict> =>
    Object.fromEntries(
        verdictsOf(measured, { past: options.past ?? new Map(), reaches: () => options.reaches === true, open: () => options.open === true }).map(
            ({ id, verdict }) => [id, verdict],
        ),
    );

const three = tests({ file: "a.test.ts", own: true, cases: { wide: 1, narrow: 1, idle: 1 } });

test("the case that notices something alone stays, what it also notices is spare, and one that notices nothing is only pointed at", () => {
    expect(judged({ tests: three, tried: tried(["a.test.ts > wide"], ["a.test.ts > narrow", "a.test.ts > wide"]) })).toEqual({
        "a.test.ts > wide": "only one",
        "a.test.ts > narrow": "covered by others",
        "a.test.ts > idle": "notices nothing",
    });
});

test("of two cases that notice the same, one stays", () => {
    const verdicts = judged({ tests: three, tried: tried(["a.test.ts > narrow", "a.test.ts > wide"]) });
    expect([verdicts["a.test.ts > wide"], verdicts["a.test.ts > narrow"]]).toEqual(["covered by others", "kept"]);
});

test("a case with a real catch behind it, or about access or data, is never spare", () => {
    const pair = tests({ file: "a.test.ts", own: true, cases: { wide: 1, "a wrong password is refused": 1, found: 1 } });
    const all = tried(["a.test.ts > a wrong password is refused", "a.test.ts > found", "a.test.ts > wide"], ["a.test.ts > wide"]);
    expect(judged({ tests: pair, tried: all }, { past: new Map([["a.test.ts > found", { caught: 1, falseAlarms: 3, flakes: 0 }]]) })).toEqual({
        "a.test.ts > wide": "only one",
        "a.test.ts > a wrong password is refused": "guards",
        "a.test.ts > found": "has caught",
    });
});

test("nothing is called spare where a test loads code nobody asked about, or time ran out", () => {
    const measured = { tests: three, tried: tried(["a.test.ts > narrow", "a.test.ts > wide"]) };
    expect(new Set(Object.values(judged(measured, { reaches: true })))).toEqual(new Set(["reaches further"]));
    expect(new Set(Object.values(judged(measured, { open: true })))).toEqual(new Set(["not finished"]));
});

test("a file that fell over whole stands behind the fault with any one of its cases", () => {
    expect(judged({ tests: three, tried: tried(["a.test.ts"], ["a.test.ts > wide"]) })).toEqual({
        "a.test.ts > wide": "only one",
        "a.test.ts > narrow": "covered by others",
        "a.test.ts > idle": "covered by others",
    });
});

test("a test from elsewhere that notices the same is enough to make one here spare", () => {
    const both = tests({ file: "a.test.ts", own: true, cases: { wide: 1 } }, { file: "far.test.ts", own: false, cases: { far: 1 } });
    const [row] = verdictsOf(
        { tests: both, tried: tried(["a.test.ts > wide", "far.test.ts > far"]) },
        { past: new Map(), reaches: () => false, open: () => false },
    );
    expect([row?.verdict, row?.by]).toEqual(["covered by others", ["far.test.ts > far"]]);
});

test.each([
    "src/node/contained.integration.test.ts > a link out of the folder is not followed",
    "src/text/outside-text.test.ts > cuts it",
    "src/a.test.ts > a refund is paid once",
])("%s is one of the tests that stay whatever they notice", (id) => {
    const [file = "", name = ""] = id.split(" > ");
    const both = tests({ file, own: true, cases: { [name]: 9 } }, { file: "b.test.ts", own: true, cases: { quick: 1 } });
    expect(judged({ tests: both, tried: tried([id, "b.test.ts > quick"]) })[id]).toBe("guards");
});
