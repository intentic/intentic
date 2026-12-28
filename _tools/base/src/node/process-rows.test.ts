import { descendantsOf, parseRows } from "./process-rows.js";

const sorted = (pids: ReadonlySet<number>): number[] => [...pids].toSorted((a, b) => a - b);

test("rows are read with a start or without one, and anything else is skipped", () => {
    expect(parseRows(" 10 1\r\n11 10 1798360000000\n13 10 Ss+\nnot a row\n\n12\n")).toEqual([
        [10, 1],
        [11, 10, 1798360000000],
        [13, 10],
    ]);
});

test("without starts the parent ids are the tree", () => {
    expect(sorted(descendantsOf(parseRows("1 0\n10 1\n11 10\n12 11\n20 1"), 10))).toEqual([10, 11, 12]);
});

// The blue screen of 2026-12-27: the program was given pid 1116, which wininit and csrss still name as their parent.
test("a program that got a dead parent's id does not own the system processes that still name it", () => {
    const rows = parseRows(
        [
            "1392 1116 1000", // csrss.exe, started at boot by an smss.exe that ended
            "1496 1116 1000", // wininit.exe, the same
            "1580 1496 1100", // services.exe
            "1816 1580 1200", // svchost.exe
            "1116 9000 500000", // the program, started long after
            "7000 1116 500100", // what it started
            "7004 7000 500100", // and that, in the same millisecond
        ].join("\n"),
    );
    expect(sorted(descendantsOf(rows, 1116))).toEqual([1116, 7000, 7004]);
    // Once the program has gone, nothing left names it truthfully.
    expect(sorted(descendantsOf(rows.filter(([pid]) => pid !== 1116), 1116))).toEqual([1116]);
});
