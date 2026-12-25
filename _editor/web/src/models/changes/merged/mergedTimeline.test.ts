import type { MergedCommit } from "@intentic/sandbox-contract/schemas/git/merged-work";
import { type DayFold, type MergedRow, mergedTimeline, plainSubject, type ReleaseMark, type TimelineDay, updatesOf } from "./mergedTimeline";

const NOON = new Date(2026, 11, 24, 12).getTime();
const HOUR = 3_600_000;

let made = 0;
const commit = (over: Partial<MergedCommit> = {}): MergedCommit => {
    made += 1;
    return { repo: `app`, sha: String(made).padStart(40, `0`), at: NOON, subject: `fix: something`, sessions: [], files: 1, additions: 1, deletions: 0, ...over };
};
const session = (id: string, title?: string) => ({ id, ...(title === undefined ? {} : { title }) });

const rowsOf = (day: TimelineDay | undefined): MergedRow[] => (day?.entries ?? []).filter((entry) => entry.type === `row`);
const foldOf = (day: TimelineDay | undefined): DayFold | undefined => day?.entries.find((entry) => entry.type === `fold`);
const releasesOf = (day: TimelineDay | undefined): ReleaseMark[] => (day?.entries ?? []).filter((entry) => entry.type === `release`);

test.each([
    [`feat(pricing): add a comparison table`, `Add a comparison table`],
    [`refactor!: drop the old wire format`, `Drop the old wire format`],
    [`Agent: Fix the login page`, `Fix the login page`],
    [`fix: restore the title (#80)`, `Restore the title`],
    [`Revert "feat(pricing): add a table"`, `Revert "Add a table"`],
    [`fix(ci): stop the run</think>I need to give you`, `Stop the run`],
    [`Settings: turn alerts on`, `Settings: turn alerts on`],
])(`the subject %p reads %p`, (subject, line) => {
    expect(plainSubject(subject)).toBe(line);
});

describe(`the updates of a row`, () => {
    test(`are its landings: one that reached two repositories counts once`, () => {
        const landed = [
            commit({ at: NOON + 9_000, subject: `feat: add exports` }),
            commit({ at: NOON, subject: `feat: add exports`, repo: `api` }),
            commit({ at: NOON - HOUR, subject: `feat: add exports` }),
        ];

        expect(updatesOf(landed).map(({ lead, commits }) => [lead, commits.map(({ repo }) => repo)])).toEqual([
            [`Add exports`, [`app`, `api`]],
            [`Add exports`, [`app`]],
        ]);
    });

    test(`stay apart where one repository took the same subject twice`, () => {
        expect(updatesOf([commit({ subject: `fix: a` }), commit({ subject: `fix: a` })])).toHaveLength(2);
    });
});

describe(`a row`, () => {
    test(`is one session's merges of a day, across repositories, led by the one a user would notice`, () => {
        const [day, ...others] = mergedTimeline([
            commit({ at: NOON + HOUR, subject: `chore: tidy`, repo: `api`, sessions: [session(`a`, `Speed up exports`)] }),
            commit({ subject: `perf: stream exports`, note: `Exports are faster.`, sessions: [session(`a`, `Speed up exports`)] }),
        ]);
        const [row, ...more] = rowsOf(day);

        expect(others).toEqual([]);
        expect(more).toEqual([]);
        expect(row).toMatchObject({ lead: `Stream exports`, at: NOON + HOUR });
        expect(row?.commits).toHaveLength(2);
    });

    test(`stands on each day its session merged something`, () => {
        const days = mergedTimeline([commit({ sessions: [session(`a`)] }), commit({ at: NOON - 24 * HOUR, sessions: [session(`a`)] })]);

        expect(days.map((day) => rowsOf(day).length)).toEqual([1, 1]);
    });

    test(`says what breaks before what is new`, () => {
        const sessions = [session(`a`)];
        const day = mergedTimeline([
            commit({ at: NOON + HOUR, subject: `perf: stream exports`, note: `Exports are faster.`, sessions }),
            commit({ subject: `refactor!: drop the old export`, breaking: `The old export is gone.`, sessions }),
        ])[0];

        expect(rowsOf(day)[0]).toMatchObject({ lead: `Drop the old export`, kind: `breaking` });
    });

    test(`names the person of a commit no session made, nobody for a session's`, () => {
        const day = mergedTimeline([commit({ author: `Ada` }), commit({ at: NOON - HOUR, sessions: [session(`private`)] })])[0];

        expect(rowsOf(day).map((row) => row.by)).toEqual([`Ada`, undefined]);
    });

    test(`holds a program's runs of a day together`, () => {
        const bot = { bot: true, author: `formatter[bot]`, subject: `style: format` };

        expect(rowsOf(mergedTimeline([commit(bot), commit({ ...bot, at: NOON - HOUR })])[0])).toHaveLength(1);
    });

    test(`says it was reverted while the revert stands, and not once that was reverted too`, () => {
        const work = commit({ note: `A new page.` });
        const undo = commit({ at: NOON + HOUR, reverts: work.sha });
        const redo = commit({ at: NOON + 2 * HOUR, reverts: undo.sha });
        const read = (commits: MergedCommit[]) => rowsOf(mergedTimeline(commits)[0]).find((row) => row.commits[0]?.sha === work.sha);

        expect(read([undo, work])).toMatchObject({ reverted: true, weight: `plain` });
        expect(read([redo, undo, work])).toMatchObject({ reverted: false, weight: `headline` });
    });

    test(`names its repository only where that is not the one most of the timeline is about`, () => {
        const day = mergedTimeline([commit(), commit({ at: NOON - 1 }), commit({ at: NOON - 2, repo: `api` })])[0];

        expect(rowsOf(day).map((row) => row.elsewhere)).toEqual([undefined, undefined, `api`]);
    });
});

describe(`a day`, () => {
    test(`shows everything while it is quiet, housekeeping folded once there is enough of it to be worth a line`, () => {
        const chores = (count: number) => Array.from({ length: count }, (_, index) => commit({ at: NOON - index, subject: `chore: ${String(index)}` }));

        const two = mergedTimeline([commit({ note: `New.` }), ...chores(2)])[0];
        expect(rowsOf(two)).toHaveLength(3);
        expect(foldOf(two)).toBeUndefined();

        const three = mergedTimeline([commit({ note: `New.` }), ...chores(3)])[0];
        expect(rowsOf(three)).toHaveLength(1);
        expect(foldOf(three)?.rows).toHaveLength(3);
    });

    test(`of many merges shows the five that matter most, in the order they were made, and folds the rest`, () => {
        const minor = Array.from({ length: 20 }, (_, index) => commit({ at: NOON - index * 60_000, subject: `fix: minor ${String(index)}` }));
        const rewrite = commit({ at: NOON - 9 * HOUR, subject: `refactor: another language`, additions: 300_000, deletions: 120_000 });
        const breaks = commit({ at: NOON - 8 * HOUR, subject: `feat!: drop the old API`, breaking: `The old API is gone.` });
        const notes = Array.from({ length: 3 }, (_, index) => commit({ at: NOON - (5 + index) * HOUR, subject: `feat: new ${String(index)}`, note: `Note ${String(index)}` }));
        const day = mergedTimeline([...minor, ...notes, breaks, rewrite])[0];

        expect(rowsOf(day).map((row) => row.lead)).toEqual([`New 0`, `New 1`, `New 2`, `Drop the old API`, `Another language`]);
        expect(foldOf(day)?.rows).toHaveLength(20);
    });

    test(`never folds the reader's own edits, nor lets them take another's place`, () => {
        const own = (index: number) => commit({ at: NOON - index * HOUR, subject: `Edit ${String(index)}.png`, own: true, additions: 0 });
        const notes = Array.from({ length: 12 }, (_, index) => commit({ at: NOON - 6 * HOUR - index, subject: `feat: new ${String(index)}`, note: `Note` }));

        const busy = mergedTimeline([own(0), own(1), ...notes])[0];
        expect(rowsOf(busy).map((row) => row.lead)).toEqual([`Edit 0.png`, `Edit 1.png`, `New 0`, `New 1`, `New 2`, `New 3`, `New 4`]);
        expect(foldOf(busy)?.rows).toHaveLength(7);

        // Named after a file whose name cannot head a commit, it reads as a chore and still is not one.
        const chores = Array.from({ length: 3 }, (_, index) => commit({ at: NOON - HOUR - index, subject: `chore: ${String(index)}` }));
        const quiet = mergedTimeline([commit({ subject: `chore: update the commit message.txt`, own: true }), ...chores])[0];
        expect(rowsOf(quiet).map((row) => [row.lead, row.weight])).toEqual([[`Update the commit message.txt`, `plain`]]);
        expect(foldOf(quiet)?.rows).toHaveLength(3);
    });

    test(`joins the releases left side by side`, () => {
        const day = mergedTimeline([commit({ tags: [`v2`], note: `Two.` }), commit({ at: NOON - HOUR, tags: [`v1`] })])[0];
        expect(releasesOf(day).map((mark) => mark.tags)).toEqual([[`v2`], [`v1`]]);

        const busy = mergedTimeline(
            Array.from({ length: 12 }, (_, index) =>
                commit({ at: NOON - index, ...(index > 9 ? { subject: `chore: x`, tags: [`v${String(20 - index)}`] } : { note: `Note ${String(index)}` }) }),
            ),
        )[0];
        expect(releasesOf(busy).map((mark) => mark.tags)).toEqual([[`v10`, `v9`]]);
    });
});

test(`an open project's timeline holds its own repositories only`, () => {
    const days = mergedTimeline([commit(), commit({ repo: `api` })], (repo) => repo === `api`);

    expect(days.flatMap(rowsOf).map((row) => row.commits[0]?.repo)).toEqual([`api`]);
});
