import { extensionIdOf } from "@intentic/extension-manifest";
import { registerExtensionMessages } from "@intentic/extension-ui/i18n";
import { messages } from "./i18n.js";
import { aBatch, anAgent, anAlert, anIssue, aPull, DAY, NOW } from "./item.testing.js";
import { manifest } from "./manifest.js";
import { alertLinesOf } from "./alertLines.js";
import { descriptionOf, repoGroupsOf, sectionsOf, telling, titleOf } from "./sections.js";
import type { Alert } from "./wire.js";

/* The order a reader sees: sections by what they owe, repositories by how much; and what a batch of alerts reads as. */

await registerExtensionMessages(extensionIdOf(manifest), messages);

test(`sections come in the order they owe a decision, what needs nobody last, the latest moved first in each`, () => {
    const items = [
        aPull({ number: 1, lane: `others`, updatedAt: NOW - 3 * DAY }),
        aPull({ number: 2 }),
        anIssue({ number: 3, agent: anAgent(`working`) }),
        aPull({ number: 4, lane: `review` }),
        anIssue({ number: 5, agent: anAgent(`needs-you`) }),
        anIssue({ number: 6 }),
        anIssue({ number: 7, lane: `closed` }),
        anIssue({ number: 8, blocked: `b1` }),
        aPull({ number: 9, lane: `pipelines` }),
        aPull({ number: 10, lane: `checks`, updatedAt: NOW }),
    ];
    expect(sectionsOf(items).map((section) => [section.id, section.items.map((item) => item.number)])).toEqual([
        [`fix`, [10, 6]],
        [`waiting`, [5]],
        [`review`, [4]],
        [`merge`, [2]],
        [`working`, [3]],
        [`others`, [9, 1]],
        [`blocked`, [8]],
        [`closed`, [7]],
    ]);
});

test(`repositories come by how much they owe, and one with nothing open is left out`, () => {
    const web = anIssue({ repo: `web`, number: 1, agent: anAgent(`working`) });
    const api = [anIssue({ repo: `api`, number: 2 }), aPull({ repo: `api`, number: 3 })];
    expect(
        repoGroupsOf([web, ...api], [`web`, `api`, `docs`]).map((group) => [group.repo, group.owed, group.items.map((item) => item.number)]),
    ).toEqual([
        [`api`, 2, [2, 3]],
        [`web`, 0, [1]],
    ]);
});

test(`a label every item in view wears is dropped, once there are enough to tell`, () => {
    const items = [anIssue({ labels: [`triage`, `bug`] }), anIssue({ labels: [`triage`] }), anIssue({ labels: [`triage`] })];
    expect(telling(items[0]!, items)).toEqual([`bug`]);
    expect(telling(items[0]!, items.slice(0, 2))).toEqual([`triage`, `bug`]);
});

test(`a row's line starts with the number as its forge writes it, and ends with the labels worth reading`, () => {
    expect(descriptionOf(anIssue(), NOW, [`bug`])).toMatch(/^#72 · someone · .+ · bug$/u);
    expect(descriptionOf(aPull({ host: `gitlab` }), NOW)).toMatch(/^!71 · /u);
});

test(`a batch goes by how much it holds, and its line says what, until it is open and lists it`, () => {
    const batch = aBatch({ title: `Insecure temporary file +1`, alerts: [anAlert(), anAlert({ number: 2 })], author: undefined });
    const waiting = { ...batch, lane: `others` as const, batchAt: NOW + DAY };
    expect(titleOf(batch)).toBe(`2 code scanning alerts`);
    expect(titleOf(anIssue({ title: `Broken` }))).toBe(`Broken`);
    expect(descriptionOf(batch, NOW)).toBe(`Insecure temporary file +1 · 1d ago`);
    expect(descriptionOf(waiting, NOW)).toMatch(/^Insecure temporary file \+1 · ready for an agent \w+/u);
    expect(descriptionOf(waiting, NOW, [], true)).toMatch(/^ready for an agent \w+/u);
    expect(descriptionOf({ ...waiting, batchAt: NOW }, NOW, [], true)).toBe(`ready for an agent in a few minutes`);
    // An issue's number is nowhere else on its row.
    expect(descriptionOf(anIssue(), NOW, [], true)).toMatch(/^#72 · /u);
});

test(`vulnerable packages read one line a package: its worst severity, and the update that settles all of its alerts`, () => {
    const advisory = (rule: string, number: number, fixedIn: string | undefined, over: Partial<Alert> = {}) =>
        anAlert({ kind: `dependabot`, rule, number, fixedIn, path: `pnpm-lock.yaml`, ...over });
    const batch = aBatch({
        kind: `dependabot`,
        alerts: [
            advisory(`tar`, 1, `7.5.9`, { dev: true }),
            advisory(`tar`, 2, `7.5.10`, { dev: true, severity: `low` }),
            advisory(`zod`, 3, `3.22.3`, { severity: `medium` }),
            advisory(`zod`, 4, undefined, { severity: `medium` }),
            advisory(`hono`, 5, `4.1.0`, { severity: `low` }),
        ],
    });
    expect(titleOf(batch)).toBe(`3 vulnerable packages`);
    expect(alertLinesOf(batch)).toEqual([
        { name: `tar`, severity: `high`, note: `update to 7.5.10 · development only`, url: `https://github.com/intentic/intentic/security/dependabot?q=is%3Aopen+package%3Atar` },
        { name: `zod`, severity: `medium`, note: `no fix yet`, url: `https://github.com/intentic/intentic/security/dependabot?q=is%3Aopen+package%3Azod` },
        { name: `hono`, severity: `low`, note: `update to 4.1.0`, url: `https://github.com/intentic/intentic/security/dependabot/5` },
    ]);
});

test(`code scanning alerts read one line a problem, by its plain name and its files, and by its rule where it has no name`, () => {
    const race = (number: number, path: string) => anAlert({ number, title: `Potential file system race condition`, path, line: number });
    const lines = alertLinesOf(
        aBatch({
            alerts: [
                race(1, `src/a.ts`),
                race(2, `src/b.ts`),
                race(2, `src/b.ts`),
                race(3, `c.ts`),
                anAlert({ number: 4, rule: `VulnerabilitiesID`, title: `3 existing vulnerabilities detected`, path: undefined, line: undefined }),
                anAlert({ number: 5, rule: `js/redos`, path: `src/d.ts`, line: undefined }),
            ],
        }),
    );
    expect(lines.map(({ name, note }) => [name, note])).toEqual([
        [`Potential file system race condition`, `a.ts:1, b.ts:2 +1`],
        [`3 existing vulnerabilities detected`, undefined],
        [`js/redos`, `d.ts`],
    ]);
    expect(lines.map(({ url }) => url)).toEqual([
        `https://github.com/intentic/intentic/security/code-scanning?query=is%3Aopen+rule%3Ajs%2Ffile-system-race`,
        `https://github.com/intentic/intentic/security/code-scanning/4`,
        `https://github.com/intentic/intentic/security/code-scanning/5`,
    ]);
});
