import { matchedNoName, namesTests, splitArgs } from "./args.js";

test("a flag keeps the value behind it, wherever the filters stand", () => {
    expect(splitArgs(["src/a.test.ts", "-t", "a name", "src/b", "--timeout", "500", "--only"])).toEqual({
        flags: ["-t", "a name", "--timeout", "500", "--only"],
        filters: ["src/a.test.ts", "src/b"],
    });
    expect(splitArgs(["--timeout=500", "src/a"])).toEqual({ flags: ["--timeout=500"], filters: ["src/a"] });
    // A name may look like a flag, and a flag bun reads no next word for leaves it a filter.
    expect(splitArgs(["-t", "--watch", "--bail", "src/a", "--", "src/b"])).toEqual({ flags: ["-t", "--watch", "--bail"], filters: ["src/a", "src/b"] });
    expect(splitArgs(["-t"])).toEqual({ flags: ["-t"], filters: [] });
});

test("a run asked for a name is told from one that was not, and one that found none from one that did", () => {
    expect([["-t", "x"], ["--test-name-pattern", "x"], ["--test-name-pattern=x"], ["--timeout", "5"], []].map(namesTests)).toEqual([true, true, true, false, false]);
    expect(matchedNoName(["src/a.test.ts:", 'error: regex "a (b)" matched 0 tests. Searched 1 file (skipping 1 test) [4.00ms]'])).toBe(true);
    expect(matchedNoName(["(pass) x", "Ran 1 test across 1 file. [4.00ms]"])).toBe(false);
});
