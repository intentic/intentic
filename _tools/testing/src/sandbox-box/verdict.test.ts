import { type Check, judge, lineOf, passes } from "./verdict.js";

const checks: Readonly<Record<"others" | "daemon", Check>> = {
    others: { expect: "the others go on", today: "fails", because: "they share a process", holdsWith: ["threads"] },
    daemon: { expect: "the daemon answers", today: "holds" },
};

const judged = (others: boolean, daemon: boolean, ...on: readonly string[]) =>
    judge(checks, { others: { held: others, saw: "down 9 s" }, daemon: { held: daemon, saw: "always" } }, new Set(on));
const verdicts = (...asked: Parameters<typeof judged>) => {
    const all = judged(...asked);
    return { passes: passes(all), verdicts: all.map(({ verdict }) => verdict) };
};

describe("a check that fails today", () => {
    it("passes the suite while it fails", () => {
        expect(verdicts(false, true)).toEqual({ passes: true, verdicts: ["known", "held"] });
        expect(verdicts(false, true, "store")).toEqual({ passes: true, verdicts: ["known", "held"] });
    });

    it("fails the suite once it holds, and says which line to change", () => {
        expect(verdicts(true, true)).toEqual({ passes: false, verdicts: ["fixed", "held"] });
        const line = (...on: readonly string[]) => lineOf({ name: "case", breaks: "one breaks" }, judged(true, true, ...on), new Set(on));
        expect(line()).toBe(
            '! case, one breaks. NOW HOLDS, so make its line today: "holds": the others go on (down 9 s); the daemon answers (always)',
        );
        expect(line("store", "files")).toContain("make its line today: \"holds\", or name the one of store, files it takes in its holdsWith");
    });

    it("is a gate as soon as a part it holds with is on", () => {
        expect(verdicts(true, true, "threads", "store")).toEqual({ passes: true, verdicts: ["held", "held"] });
        expect(verdicts(false, true, "threads")).toEqual({ passes: false, verdicts: ["broke", "held"] });
    });
});

it("a check that holds today fails the suite when it does not, whatever else is known to fail", () => {
    expect(verdicts(false, false)).toEqual({ passes: false, verdicts: ["known", "broke"] });
});
