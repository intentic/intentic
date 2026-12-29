import type { AutomationRun } from "@intentic/sandbox-contract/schemas/automations";
import { failureStreak, runEntries, unsaidRuns } from "./runHistory";

const run = (at: number, outcome: AutomationRun[`outcome`], detail?: string): AutomationRun => ({ at, outcome, detail });

test(`consecutive runs that say the same are one entry; a new result, reason or ending starts another`, () => {
    const entries = runEntries([
        run(9, `error`, `org disabled`),
        run(8, `error`, `org disabled`),
        { ...run(7, `completed`), said: `Followed 2 accounts.` },
        { ...run(6, `completed`), said: `Nothing to post.` },
        { ...run(5, `completed`), said: `Nothing to post.` },
        run(4, `completed`, `Told 2 devices.`),
        run(3, `skipped`, `a`),
        run(2, `skipped`, `b`),
        run(1, `skipped`, `b`),
    ]);
    expect(entries.map((entry) => [entry.outcome, entry.words, entry.reason, entry.count, entry.newest.at, entry.oldestAt])).toEqual([
        [`error`, undefined, `org disabled`, 2, 9, 8],
        [`completed`, `Followed 2 accounts.`, undefined, 1, 7, 7],
        [`completed`, `Nothing to post.`, undefined, 2, 6, 5],
        [`completed`, `Told 2 devices.`, undefined, 1, 4, 4],
        [`skipped`, undefined, `a`, 1, 3, 3],
        [`skipped`, undefined, `b`, 2, 2, 1],
    ]);
});

// A run refused for a spent allowance and carried on by the sandbox has not failed: it neither counts nor ends the streak.
test(`the streak counts failures from the newest, passing over runs the sandbox carried on`, () => {
    const streak = (...outcomes: AutomationRun[`outcome`][]): number => failureStreak(outcomes.map((outcome, index) => run(9 - index, outcome)));
    expect(streak(`carried`, `error`, `carried`, `error`, `skipped`, `error`)).toBe(2);
    expect(streak(`carried`, `completed`, `error`)).toBe(0);
});

test(`the history leaves out what the page says over it: the failure its strip opens with, and a watch still waiting`, () => {
    const left = (runs: AutomationRun[], failure?: AutomationRun, standing?: string): number[] => unsaidRuns(runs, failure, standing).map(({ at }) => at);
    const failing = [run(9, `error`, `403`), run(8, `error`, `403`), run(7, `error`, `timed out`), run(6, `completed`), run(5, `error`, `403`)];
    expect(left(failing, failing[0])).toEqual([7, 6, 5]);
    expect(left(failing.slice(0, 2), failing[0])).toEqual([]);
    expect(left(failing)).toEqual([9, 8, 7, 6, 5]);
    expect(left([run(3, `skipped`, `no pg 9 yet`), run(2, `skipped`, `npm did not answer`), run(1, `completed`)], undefined, `no pg 9 yet`)).toEqual([2, 1]);
});
