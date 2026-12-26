import { unstubbed } from "@intentic/testing";
import type { Logger } from "pino";
import { placementClock, preflightClock } from "./preflight-clock.js";

const START = 1_800_000_000_000;

afterEach(() => jest.useRealTimers());

// A setup that took `tookMs` in two stages, and every line it left.
const linesOf = (clockOf: () => ReturnType<typeof preflightClock>, tookMs: number): unknown[][] => {
    jest.useFakeTimers({ now: START });
    const lines: unknown[][] = [];
    const clock = clockOf();
    jest.setSystemTime(START + 1_000);
    clock.mark("compose");
    jest.setSystemTime(START + tookMs);
    clock.mark("rebase");
    clock.report(unstubbed<Logger>("logger", { warn: (...said: unknown[]) => void lines.push(said) }));
    return lines;
};

// 2026-12-26: a turn 54 seconds in the making logged its preflight's five, and nothing of the workspace set up before it.
test("a workspace slow to come up says whose, how long, and when each step was done", () => {
    expect(linesOf(() => placementClock("tea"), 48_000)).toStrictEqual([
        [{ conversationId: "tea", placementMs: 48_000, stages: { compose: 1_000, rebase: 48_000 } }, expect.stringContaining("turn placement slow")],
    ]);
    expect(linesOf(preflightClock, 6_000)).toStrictEqual([
        [{ preflightMs: 6_000, stages: { compose: 1_000, rebase: 6_000 } }, expect.stringContaining("turn preflight slow")],
    ]);
});

test("one that comes up in good time says nothing", () => {
    expect(linesOf(() => placementClock("tea"), 2_000)).toStrictEqual([]);
    expect(linesOf(preflightClock, 2_000)).toStrictEqual([]);
});
