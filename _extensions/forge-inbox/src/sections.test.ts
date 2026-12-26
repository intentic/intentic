import { anAgent, anIssue, aPull, DAY, NOW } from "./item.testing.js";
import { descriptionOf, repoGroupsOf, sectionsOf, telling } from "./sections.js";

/* The order a reader sees: sections by what they owe, repositories by how much. */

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
