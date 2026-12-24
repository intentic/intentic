import { registerExtensionMessages } from "@intentic/extension-ui/i18n";
import { extensionIdOf } from "@intentic/extension-manifest";
import { messages } from "./i18n.js";
import { anAgent, anIssue, aPull, DAY, NOW } from "./item.testing.js";
import { manifest } from "./manifest.js";
import { descriptionOf, repoGroupsOf, sectionOf, sectionsOf, telling } from "./sections.js";

await registerExtensionMessages(extensionIdOf(manifest), messages);

/* The order a reader sees: sections by what they owe, repositories by how much, and the one line under a title. */

describe(`sections`, () => {
    it(`puts what is owed first, in the order it owes a decision, and what needs nobody last`, () => {
        const items = [
            aPull({ number: 1, lane: `others` }),
            aPull({ number: 2 }),
            anIssue({ number: 3, agent: anAgent(`working`) }),
            aPull({ number: 4, lane: `review` }),
            anIssue({ number: 5, agent: anAgent(`needs-you`) }),
            anIssue({ number: 6 }),
            anIssue({ number: 7, lane: `closed`, closedAt: NOW, actions: [`reopen`] }),
            anIssue({ number: 8, blocked: `b1` }),
        ];
        expect(sectionsOf(items).map((section) => [section.id, section.items.map((item) => item.number)])).toEqual([
            [`fix`, [6]],
            [`waiting`, [5]],
            [`review`, [4]],
            [`merge`, [2]],
            [`working`, [3]],
            [`others`, [1]],
            [`blocked`, [8]],
            [`closed`, [7]],
        ]);
    });

    it(`puts a failing run the Pipelines board owns with what waits on others, not with what needs a fix`, () => {
        expect(sectionOf(aPull({ lane: `pipelines`, pipelines: { runId: 1, url: `u` } }))).toBe(`others`);
        expect(sectionOf(aPull({ lane: `checks` }))).toBe(`fix`);
    });

    it(`sorts a section by what moved last`, () => {
        const older = anIssue({ number: 1, updatedAt: NOW - 3 * DAY });
        const newer = anIssue({ number: 2, updatedAt: NOW - DAY });
        expect(sectionsOf([older, newer])[0]?.items.map((item) => item.number)).toEqual([2, 1]);
    });
});

describe(`repoGroupsOf`, () => {
    it(`groups every repository's items, the one owing most first, and leaves out a repository with nothing open`, () => {
        const web = anIssue({ id: `web:issue:1`, repo: `web`, number: 1, agent: anAgent(`working`) });
        const api = [anIssue({ id: `api:issue:2`, repo: `api`, number: 2 }), aPull({ id: `api:pull:3`, repo: `api`, number: 3 })];
        expect(repoGroupsOf([web, ...api], [`web`, `api`, `docs`]).map((group) => [group.repo, group.owed, group.items.map((item) => item.number)])).toEqual([
            [`api`, 2, [2, 3]],
            [`web`, 0, [1]],
        ]);
    });
});

describe(`telling`, () => {
    it(`drops a label every item in view wears, once there are enough to tell`, () => {
        const items = [anIssue({ labels: [`triage`, `bug`] }), anIssue({ number: 73, labels: [`triage`] }), anIssue({ number: 74, labels: [`triage`] })];
        expect(telling(items[0]!, items)).toEqual([`bug`]);
        expect(telling(items[0]!, items.slice(0, 2))).toEqual([`triage`, `bug`]);
    });
});

describe(`descriptionOf`, () => {
    it(`says the number, who, when, what stands in the way and the telling labels`, () => {
        expect(descriptionOf(aPull({ updatedAt: NOW - 2 * DAY }), NOW)).toMatch(/^#71 · you · .+ · into main$/u);
        expect(descriptionOf(anIssue({ updatedAt: NOW - DAY }), NOW, [`bug`])).toMatch(/^#72 · someone · .+ · bug$/u);
        expect(descriptionOf(aPull({ lane: `author`, pull: { ...aPull().pull!, draft: true } }), NOW)).toContain(`draft`);
        expect(descriptionOf(anIssue({ fixedBy: { sha: `0123456789abcdef`, subject: `fix`, pushed: true } }), NOW)).toContain(`fixed in 0123456, pushed`);
    });

    it(`writes a GitLab merge request's number as GitLab does`, () => {
        expect(descriptionOf(aPull({ host: `gitlab` }), NOW)).toMatch(/^!71 · /u);
    });
});
