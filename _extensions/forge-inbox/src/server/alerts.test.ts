import { anAlert, DAY, NOW } from "../item.testing.js";
import type { RepoState } from "../wire.js";
import { ALERT_POLICY, batched, batchItems } from "./alerts.js";

/* When GitHub's security alerts become an agent's work, and how many at a time. */

const HOUR = 60 * 60_000;
const repo: RepoState = { repo: `intentic`, host: `github`, project: `intentic/intentic`, url: `https://github.com/intentic/intentic`, truncated: false };
const many = (count: number, from = 1) => Array.from({ length: count }, (_, index) => anAlert({ number: from + index }));
const numbersOf = (batches: ReturnType<typeof batched>): number[][] => Object.values(batches).map((batch) => batch.alerts);

describe(`code scanning alerts`, () => {
    it(`go to one agent a day a repository: what arrives meanwhile waits for the next day's batch, together`, () => {
        const first = batched({}, `intentic`, many(2), NOW);
        expect(numbersOf(first)).toEqual([[1, 2]]);
        const sameDay = batched(first, `intentic`, many(5), NOW + 23 * HOUR);
        expect(sameDay).toEqual(first);
        const nextDay = batched(sameDay, `intentic`, many(5), NOW + DAY);
        expect(numbersOf(nextDay)).toEqual([
            [1, 2],
            [3, 4, 5],
        ]);
    });

    it(`are cut at twenty, the worst first, so a backlog is worked down a batch a day`, () => {
        const backlog = [...many(24), anAlert({ number: 90, severity: `critical` }), anAlert({ number: 91, severity: `low` })];
        const first = batched({}, `intentic`, backlog, NOW);
        expect(numbersOf(first)[0]).toHaveLength(ALERT_POLICY[`code-scanning`].atMost);
        expect(numbersOf(first)[0]?.[0]).toBe(90);
        expect(numbersOf(first)[0]).not.toContain(91);
        expect(numbersOf(batched(first, `intentic`, backlog, NOW + DAY))[1]).toEqual([20, 21, 22, 23, 24, 91]);
    });

    it(`are never handed out twice: one nobody settled stays in the batch it was cut into`, () => {
        const first = batched({}, `intentic`, many(2), NOW);
        expect(batched(first, `intentic`, many(1), NOW + 9 * DAY)).toEqual(first);
    });

    it(`all closed within the day still hold the next batch to the day, then are forgotten`, () => {
        const first = batched({}, `intentic`, many(1), NOW);
        expect(batched(first, `intentic`, many(1, 7), NOW + HOUR)).toEqual(first);
        expect(numbersOf(batched(first, `intentic`, many(1, 7), NOW + DAY))).toEqual([[7]]);
    });
});

test(`malware goes out the round it is read, beside a code scanning batch cut a minute ago`, () => {
    const scanned = batched({}, `intentic`, many(1), NOW);
    const both = batched(scanned, `intentic`, [...many(1), anAlert({ kind: `malware`, number: 1, rule: `evil-pkg` })], NOW + 60_000);
    expect(Object.keys(both)).toEqual([`intentic:malware:1`, `intentic:code-scanning:1`]);
    // A second one a round later does not wait for a day either.
    const again = batched(both, `intentic`, [...many(1), ...[1, 2].map((number) => anAlert({ kind: `malware`, number }))], NOW + 120_000);
    expect(Object.keys(again)).toContain(`intentic:malware:2`);
});

test(`one repository's read leaves another's batches alone`, () => {
    const other = batched({}, `web`, many(1), NOW);
    expect(batched(other, `intentic`, [], NOW + 9 * DAY)).toEqual(other);
});

describe(`a batch as an item`, () => {
    const alerts = [anAlert({ number: 1 }), anAlert({ number: 2, rule: `js/bad-tag-filter`, severity: `critical` }), anAlert({ number: 3 })];
    const batches = batched({}, `intentic`, alerts, NOW);

    it(`is named by its rules, holds its open alerts worst first, and takes the agent press alone`, () => {
        const [item] = batchItems(batches, repo, alerts);
        expect(item).toMatchObject({ id: `intentic:code-scanning:3`, title: `js/file-system-race ×2, js/bad-tag-filter`, lane: `fix`, actions: [`fix`], updatedAt: NOW });
        expect(item?.url).toBe(`https://github.com/intentic/intentic/security/code-scanning`);
        expect(item?.alerts?.map((alert) => alert.number)).toEqual([2, 1, 3]);
    });

    it(`keeps its id as alerts close, and leaves the board with the last of them`, () => {
        const shrunk = batchItems(batches, repo, [alerts[0]!]);
        expect(shrunk.map((item) => [item.id, item.alerts?.length])).toEqual([[`intentic:code-scanning:3`, 1]]);
        expect(batchItems(batches, repo, [])).toEqual([]);
    });
});
