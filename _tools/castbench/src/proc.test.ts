import { parseStat, ticksBetween } from "./proc.js";

it("reads a stat line past its command name, which may hold spaces and parentheses", () => {
    expect(parseStat("77 (Web Content (x)) R 1 77 1 0 -1 0 0 0 0 0 11 22 0 0 20 0 1 0 5 0 0")).toEqual({ pid: 77, comm: "Web Content (x)", ppid: 1, ticks: 33 });
    expect(parseStat("no parentheses here")).toBeUndefined();
    expect(parseStat("1 (x) S")).toBeUndefined();
});

it("counts a process from its first reading, one started since from zero, and never goes negative for one that left", () => {
    expect(ticksBetween(new Map([[10, 500], [12, 900]]), new Map([[10, 600], [11, 40]]))).toBe(140);
});
