import type { AutomationRun } from "@intentic/sandbox-contract/schemas/automations";
import { failureStreak, runEntries } from "./runHistory";

const run = (at: number, outcome: AutomationRun[`outcome`], detail?: string): AutomationRun => ({ at, outcome, detail });

test(`consecutive runs that ended the same way for the same reason are one entry; completed ones never fold`, () => {
    const entries = runEntries([
        run(8, `error`, `org disabled`),
        run(7, `error`, `org disabled`),
        run(6, `completed`, `done`),
        run(5, `completed`, `done`),
        run(4, `skipped`, `a`),
        run(3, `skipped`, `b`),
        run(2, `skipped`, `b`),
        run(1, `error`, `org disabled`),
    ]);
    expect(entries.map((entry) => [entry.outcome, entry.count, entry.newest.at, entry.oldestAt])).toEqual([
        [`error`, 2, 8, 7],
        [`completed`, 1, 6, 6],
        [`completed`, 1, 5, 5],
        [`skipped`, 1, 4, 4],
        [`skipped`, 2, 3, 2],
        [`error`, 1, 1, 1],
    ]);
});

// A run refused for a spent allowance and carried on by the sandbox has not failed: it neither counts nor ends the streak.
test(`the streak counts failures from the newest, passing over runs the sandbox carried on`, () => {
    const streak = (...outcomes: AutomationRun[`outcome`][]): number => failureStreak(outcomes.map((outcome, index) => run(9 - index, outcome)));
    expect(streak(`carried`, `error`, `carried`, `error`, `skipped`, `error`)).toBe(2);
    expect(streak(`carried`, `completed`, `error`)).toBe(0);
});
