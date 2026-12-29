import { type Decision, decide, MARGIN } from "./gate.js";
import type { Known } from "./report.js";
import type { Compared } from "./stats.js";

const side = (chromium: string): Known => ({ engine: "/engine", program: "/program", switches: [], chromium });
const found = (change: number, off: number): Compared => ({
    rounds: 12,
    a: 100,
    b: 100 * (1 + change),
    change,
    low: change - off,
    high: change + off,
    findable: off * 1.3,
    verdict: change - off > 0 ? "slower" : change + off < 0 ? "faster" : "no difference seen",
});
const decided = (published: string, built: string, start: Compared): Decision =>
    decide(true, { a: side(published), b: side(built), figures: { start, memory: found(0, 0.01) } });

const OURS = "156.0.8078.159";
const NEXT = "156.0.8078.168";

test("a slowdown the run proves on the same Chromium holds the engine back", () => {
    const { isHeld, level, says } = decided(OURS, OURS, found(MARGIN + 0.03, 0.02));
    expect([isHeld, level]).toEqual([true, "error"]);
    expect(says).toContain("Start, to the first page drawn: +5.0% (+3.0% to +7.0%)");
    expect(says).not.toContain("Memory");
});

test("a slowdown somebody chose is published, and still said", () => {
    const sides = { a: side(OURS), b: side(OURS), figures: { memory: found(MARGIN + 0.03, 0.01) } };
    const { isHeld, level, says } = decide(true, sides, true);
    expect([isHeld, level]).toEqual([false, "warning"]);
    expect(says).toContain("+5.0%");
    expect(decide(true, sides).isHeld).toBe(true);
});

test("the same with another Chromium is published with a warning, for it has security fixes", () => {
    const { isHeld, level, says } = decided(OURS, NEXT, found(MARGIN + 0.03, 0.02));
    expect([isHeld, level]).toEqual([false, "warning"]);
    expect(says).toContain("+5.0%");
});

test.each([
    ["none at all", found(0, 0.02)],
    ["one that may be none", found(0.05, 0.06)],
    ["one that is proven and may be within the margin", found(MARGIN + 0.01, 0.015)],
    ["a speedup", found(-0.1, 0.02)],
])("%s holds nothing back", (_, start) => {
    expect(decided(OURS, OURS, start)).toMatchObject({ isHeld: false, level: "notice" });
});

test("nothing to compare with, and nothing measured, hold nothing back and say so", () => {
    expect(decide(false, undefined)).toMatchObject({ isHeld: false, level: "notice", says: expect.stringContaining("No engine is published") });
    expect(decide(true, undefined)).toMatchObject({ isHeld: false, level: "warning", says: expect.stringContaining("the measuring broke") });
});
