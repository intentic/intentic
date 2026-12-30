import { anAlert, DAY, NOW } from "../item.testing.js";
import type { Alert, RepoState } from "../wire.js";
import { batched, batchItems } from "./alerts.js";

/* When GitHub's security alerts become an agent's work, and how many at a time. */

const HOUR = 60 * 60_000;
const repo: RepoState = { repo: `intentic`, host: `github`, project: `intentic/intentic`, url: `https://github.com/intentic/intentic`, truncated: false };
const many = (count: number, from = 1) => Array.from({ length: count }, (_, index) => anAlert({ number: from + index }));
const numbersOf = (batches: ReturnType<typeof batched>): number[][] => Object.values(batches).map((batch) => batch.alerts);

test(`code scanning alerts go to one agent a day a repository, none of them twice`, () => {
    const first = batched({}, `intentic`, many(2), NOW);
    expect(numbersOf(first)).toEqual([[1, 2]]);
    expect(batched(first, `intentic`, many(5), NOW + 23 * HOUR)).toEqual(first);
    expect(numbersOf(batched(first, `intentic`, many(5), NOW + DAY))).toEqual([
        [1, 2],
        [3, 4, 5],
    ]);
    // One nobody settled stays in the batch it was cut into.
    expect(batched(first, `intentic`, many(1), NOW + 9 * DAY)).toEqual(first);
    // All closed within the day still hold the next batch to the day, then are forgotten.
    expect(batched(first, `intentic`, many(1, 7), NOW + HOUR)).toEqual(first);
    expect(numbersOf(batched(first, `intentic`, many(1, 7), NOW + DAY))).toEqual([[7]]);
    // Another repository's read leaves them alone.
    expect(batched(first, `web`, [], NOW + 9 * DAY)).toEqual(first);
});

test(`a backlog is cut at twenty, the worst first, and worked down a batch a day`, () => {
    const backlog = [...many(24), anAlert({ number: 90, severity: `critical` }), anAlert({ number: 91, severity: `low` })];
    const first = batched({}, `intentic`, backlog, NOW);
    expect(numbersOf(first)).toEqual([[90, ...many(19).map((alert) => alert.number)]]);
    expect(numbersOf(batched(first, `intentic`, backlog, NOW + DAY))[1]).toEqual([20, 21, 22, 23, 24, 91]);
});

test(`malware goes out the round it is read, whatever was cut a minute ago`, () => {
    const malware = (count: number) => Array.from({ length: count }, (_, index) => anAlert({ kind: `malware`, number: index + 1 }));
    const scanned = batched({}, `intentic`, many(1), NOW);
    const both = batched(scanned, `intentic`, [...many(1), ...malware(1)], NOW + 60_000);
    const again = batched(both, `intentic`, [...many(1), ...malware(2)], NOW + 120_000);
    expect(Object.keys(again).toSorted()).toEqual([`intentic:code-scanning:1`, `intentic:malware:1`, `intentic:malware:2`]);
});

test(`a batch is one item: its open alerts worst first, its id kept as they close, gone with the last`, () => {
    const alerts = [anAlert({ number: 1 }), anAlert({ number: 2, rule: `js/bad-tag-filter`, severity: `critical` }), anAlert({ number: 3 })];
    const batches = batched({}, `intentic`, alerts, NOW);
    const shown = (open: typeof alerts) =>
        batchItems(batches, repo, open).map((item) => [item.id, item.actions, item.alerts?.map((alert) => alert.number)]);
    expect(shown(alerts)).toEqual([[`intentic:code-scanning:3`, [`fix`], [2, 1, 3]]]);
    expect(shown(alerts.slice(0, 1))).toEqual([[`intentic:code-scanning:3`, [`fix`], [1]]]);
    expect(shown([])).toEqual([]);
});

test(`vulnerable packages go out by package, twenty a day, each with all of its alerts`, () => {
    const advisory = (number: number, rule: string, severity: Alert[`severity`] = `low`) => anAlert({ kind: `dependabot`, number, rule, severity });
    const lone = Array.from({ length: 21 }, (_, index) => advisory(100 + index, `pkg-${index + 10}`));
    // tar's worst alert is critical, so its milder one goes out with it, ahead of every other package.
    const open = [...lone, advisory(1, `tar`), advisory(2, `tar`, `critical`), advisory(3, `tar`)];
    const batches = batched({}, `intentic`, open, NOW);
    expect(numbersOf(batches)).toEqual([[2, 1, 3, ...lone.slice(0, 19).map((alert) => alert.number)]]);
    expect(batchItems(batches, repo, open)[0]?.title).toBe(`tar, pkg-10, pkg-11 +17`);
});

test(`a code scanning batch is named by the worst thing found, in the scanner's words, and how many more kinds there are`, () => {
    const open = [anAlert({ number: 1, title: `Potential file system race condition` }), anAlert({ number: 2, title: `Potential file system race condition` })];
    const titled = (alerts: readonly Alert[]) => batchItems(batched({}, `intentic`, alerts, NOW), repo, alerts)[0]?.title;
    expect(titled(open)).toBe(`Potential file system race condition`);
    expect(titled([...open, anAlert({ number: 3, rule: `SASTID`, severity: `medium` }), anAlert({ number: 4, rule: `js/xss`, title: `Client-side cross-site scripting`, severity: `critical` })])).toBe(
        `Client-side cross-site scripting +2`,
    );
});

test(`what waits for the next batch is an item of its own, with no press, until it is cut`, () => {
    const batches = batched({}, `intentic`, many(1), NOW);
    const shown = (now: number): readonly (readonly unknown[])[] =>
        batchItems(batched(batches, `intentic`, many(3), now), repo, many(3)).map((item) => [item.id, item.lane, item.actions, item.alerts?.map((alert) => alert.number), item.batchAt]);
    const cut = [`intentic:code-scanning:1`, `fix`, [`fix`], [1], undefined];
    expect(shown(NOW + HOUR)).toEqual([cut, [`intentic:code-scanning:waiting`, `others`, [], [2, 3], NOW + DAY]]);
    expect(shown(NOW + DAY)).toEqual([cut, [`intentic:code-scanning:3`, `fix`, [`fix`], [2, 3], undefined]]);
});
