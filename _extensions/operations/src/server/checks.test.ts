import { ChecksFileSchema, faultsOf, timeOf } from "./checks.js";

/* What a repository may declare, and what each assertion makes of an answer. */

const NOW = Date.parse(`2026-12-28T12:00:00Z`);
const HOUR = 60 * 60_000;
const checkOf = (rest: object) => ChecksFileSchema.parse({ checks: [{ name: `it`, url: `https://example.com/status`, ...rest }] }).checks[0]!;
const noCommit = async () => undefined;

test(`an answer holds by its status alone unless the check asks for more`, async () => {
    expect(await faultsOf(checkOf({}), { status: 204 }, NOW, noCommit)).toEqual([]);
    expect(await faultsOf(checkOf({}), { status: 503 }, NOW, noCommit)).toEqual([`Answered HTTP 503`]);
    expect(await faultsOf(checkOf({ status: 401 }), { status: 401 }, NOW, noCommit)).toEqual([]);
    expect(await faultsOf(checkOf({ expect: [{ at: `a`, is: 1 }] }), { status: 200 }, NOW, noCommit)).toEqual([`Answered something other than JSON`]);
});

test(`a value is compared where its path leads, through lists too, and every fault is said`, async () => {
    const check = checkOf({ expect: [{ at: `overall`, is: `operational` }, { at: `components.1.up`, is: true }, { at: `checked`, within: `15m` }] });
    const good = { overall: `operational`, components: [{}, { up: true }], checked: `2026-12-28T11:50:00Z` };
    expect(await faultsOf(check, { status: 200, json: good }, NOW, noCommit)).toEqual([]);
    expect(await faultsOf(check, { status: 200, json: { overall: `down`, checked: `2026-12-28T11:00:00Z` } }, NOW, noCommit)).toEqual([
        `overall is "down", not "operational"`,
        `components.1.up is nothing, not true`,
        `checked is 2026-12-28T11:00:00.000Z, too long ago`,
    ]);
});

test(`something built is behind once a commit to its paths has had its time`, async () => {
    const check = checkOf({ expect: [{ at: `buildId`, afterCommit: { paths: [`site`], within: `6h` } }] });
    const asked: unknown[] = [];
    const lastCommit = async (...args: unknown[]) => {
        asked.push(args);
        return NOW - 8 * HOUR;
    };
    const built = (at: number) => ({ status: 200, json: { buildId: String(at) } });
    expect(await faultsOf(check, built(NOW - 7 * HOUR), NOW, lastCommit)).toEqual([]);
    expect(await faultsOf(check, built(NOW - 9 * HOUR), NOW, lastCommit)).toEqual([`buildId is 2026-12-28T03:00:00.000Z, older than the commit of 2026-12-28T04:00:00.000Z`]);
    expect(await faultsOf(check, built(NOW - 9 * HOUR), NOW, noCommit)).toEqual([]);
    expect(asked[0]).toEqual([undefined, [`site`], NOW - 6 * HOUR]);
});

test(`a time is read as ISO, or in seconds or milliseconds`, () => {
    expect(timeOf(`2026-12-28T12:00:00Z`)).toBe(NOW);
    expect(timeOf(NOW)).toBe(NOW);
    expect(timeOf(String(NOW / 1000))).toBe(NOW);
    expect([timeOf(`soon`), timeOf(undefined), timeOf(null), timeOf({})]).toEqual([undefined, undefined, undefined, undefined]);
});

test(`a file that says something else is refused whole: a misspelt key, a bad length, two checks of one name, no web address`, () => {
    const refused = (checks: readonly object[]) => ChecksFileSchema.safeParse({ checks }).success;
    const url = `https://example.com`;
    expect(refused([{ name: `a`, url }])).toBe(true);
    expect(refused([{ name: `a`, url, expects: [] }])).toBe(false);
    expect(refused([{ name: `a`, url, for: `5 minutes` }])).toBe(false);
    expect(refused([{ name: `a`, url }, { name: `a`, url }])).toBe(false);
    expect(refused([{ name: `a`, url: `file:///etc/passwd` }])).toBe(false);
});
