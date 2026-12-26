import { extensionIdOf } from "@intentic/extension-manifest";
import { registerExtensionMessages } from "@intentic/extension-ui/i18n";
import { messages } from "./i18n.js";
import { aBatch, anAgent, anAlert, anIssue, aPull, DAY, NOW } from "./item.testing.js";
import { manifest } from "./manifest.js";
import { descriptionOf, packagesOf, repoGroupsOf, sectionsOf, telling } from "./sections.js";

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

test(`vulnerable packages read one line a package: its worst alert, and the version that settles all of them`, () => {
    const advisory = (rule: string, number: number, fixedIn: string | undefined, dev?: boolean) =>
        anAlert({ kind: `dependabot`, rule, number, fixedIn, dev, path: `pnpm-lock.yaml` });
    const alerts = [
        advisory(`tar`, 1, `7.5.9`, true),
        advisory(`tar`, 2, `7.5.10`, true),
        advisory(`zod`, 3, `3.22.3`),
        advisory(`zod`, 4, undefined),
    ];
    expect(packagesOf(alerts).map((one) => [one.name, one.worst.number, one.more, one.paths, one.fixedIn, one.dev])).toEqual([
        [`tar`, 1, 1, [`pnpm-lock.yaml`], `7.5.10`, true],
        [`zod`, 3, 1, [`pnpm-lock.yaml`], undefined, false],
    ]);
    const batch = aBatch({ kind: `dependabot`, alerts, author: undefined });
    expect(descriptionOf(batch, NOW)).toBe(`2 vulnerable packages · 1d ago`);
    expect(descriptionOf({ ...batch, lane: `others`, batchAt: NOW + DAY }, NOW)).toMatch(/^2 vulnerable packages · next batch \w+/u);
    expect(descriptionOf({ ...batch, lane: `others`, batchAt: NOW }, NOW)).toBe(`2 vulnerable packages · next batch in a few minutes`);
});
