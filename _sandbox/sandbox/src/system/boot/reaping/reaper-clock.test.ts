import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { ONE_SHOT_OWNER } from "../../../seams/workload-stamp.js";
import { DEADLINE_SLACK_MS } from "../generation-sweep.js";
import { bothLeft, createPassClock, NOTHING_LEFT, nextPassAt, processesLeft } from "./reaper-clock.js";

/* When the reaper looks again: a minute on while something holds, at the soonest due instant, else never. */

afterEach(() => {
    jest.useRealTimers();
});

test("the next pass is a minute on while anything holds, at the soonest due instant otherwise, and never on nothing", () => {
    expect(nextPassAt(NOTHING_LEFT, 1_000, 60_000)).toBeUndefined();
    expect(nextPassAt({ held: true, dueAt: undefined }, 1_000, 60_000)).toBe(61_000);
    expect(nextPassAt({ held: false, dueAt: 5_000 }, 1_000, 60_000)).toBe(5_000);
    // A due instant already past is now, and one sooner than the minute wins over it.
    expect(nextPassAt({ held: false, dueAt: 500 }, 1_000, 60_000)).toBe(1_000);
    expect(nextPassAt({ held: true, dueAt: 30_000 }, 1_000, 60_000)).toBe(30_000);
    expect(bothLeft({ held: false, dueAt: 9 }, { held: true, dueAt: 4 })).toEqual({ held: true, dueAt: 4 });
});

test("a one-shot helper of the daemon's group holds the minute, and a detached child anywhere is due just past its deadline's slack", () => {
    const GROUP = 7;
    expect(processesLeft([{ owner: "conv-1", pgrp: GROUP, stamps: undefined }], GROUP)).toEqual(NOTHING_LEFT);
    expect(processesLeft([{ owner: ONE_SHOT_OWNER, pgrp: GROUP, stamps: undefined }], GROUP)).toEqual({ held: true, dueAt: undefined });
    // One outside the group is no helper of this daemon's, and the sweep never reaps it.
    expect(processesLeft([{ owner: ONE_SHOT_OWNER, pgrp: 8, stamps: undefined }], GROUP)).toEqual(NOTHING_LEFT);
    const watched = { owner: "conv-1", pgrp: 8, stamps: { detached: "watch-check", deadlineAt: 50_000 } } as const;
    expect(processesLeft([watched, { owner: "conv-2", pgrp: 9, stamps: { detached: "edit-rule", deadlineAt: 90_000 } }], GROUP)).toEqual({
        held: false,
        dueAt: 50_000 + DEADLINE_SLACK_MS + 1,
    });
    // A deadline on a child that is not detached is its runner's to keep.
    expect(processesLeft([{ owner: "conv-1", pgrp: GROUP, stamps: { deadlineAt: 50_000 } }], GROUP)).toEqual(NOTHING_LEFT);
});

test("the clock arms one timer at the instant asked, replaces it, and holds none when told nothing is due", async () => {
    jest.useFakeTimers();
    let runs = 0;
    const clock = createPassClock(() => {
        runs += 1;
    });
    clock.set(Date.now() + 10_000);
    clock.set(Date.now() + 20_000);
    expect(jest.getTimerCount()).toBe(1);
    await advanceTimersByTimeAsync(19_999);
    expect(runs).toBe(0);
    await advanceTimersByTimeAsync(1);
    expect(runs).toBe(1);
    clock.set(Date.now() + 5_000);
    clock.set(undefined);
    expect(jest.getTimerCount()).toBe(0);
    // Brought forward, never put back.
    clock.sooner(Date.now() + 9_000);
    clock.sooner(Date.now() + 20_000);
    clock.sooner(Date.now() + 5_000);
    expect(jest.getTimerCount()).toBe(1);
    await advanceTimersByTimeAsync(5_000);
    expect(runs).toBe(2);
    clock.set(Date.now() + 5_000);
    clock.stop();
    expect(jest.getTimerCount()).toBe(0);
});
