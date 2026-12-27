import { initialOf, placeInUnit, runOf, stripItems, type StripGroup, type StripTab } from "./stripTab";

const group = (id: string): StripGroup => ({ id, label: id, mark: { kind: `icon`, icon: `user` }, current: false });
const tab = (id: string, extra: Partial<StripTab> = {}): StripTab => ({ id, label: id, icon: `globe`, closable: true, pinned: false, ...extra });

// What the strip draws, read back as a line: a label is `[id]`, a seam `|` before whatever starts a new run.
const drawn = (tabs: readonly StripTab[]): string =>
    stripItems(tabs)
        .map((item) => `${item.seam ? `| ` : ``}${item.kind === `label` ? `[${item.group.id}]` : item.tab.id}`)
        .join(` `);

describe(`the strip's runs`, () => {
    test(`every window's run opens with its label, one per window, and each new run past the first gets a seam`, () => {
        const agent = group(`agent`);
        const own = group(`own`);
        expect(drawn([tab(`a1`, { group: agent }), tab(`a2`, { group: agent }), tab(`o1`, { group: own })])).toBe(`[agent] a1 a2 | [own] o1`);
    });
});

test.each([
    [`fix the login redirect`, `F`],
    [`Łódź trip planner`, `Ł`],
    [`🚀 "Ship" the release`, `S`],
    [`#42 flaky test`, `4`],
    [`— …`, undefined],
])(`the initial of %s is its first letter or digit`, (name, initial) => {
    expect(initialOf(name)).toBe(initial);
});

describe(`a tab's run, the tabs it can be dragged among`, () => {
    test(`is its own window's movable pages, never a pin or another window's`, () => {
        const agent = group(`agent`);
        const own = group(`own`);
        const tabs = [
            tab(`app`, { pinned: true, movable: false }),
            tab(`a1`, { group: agent, movable: true }),
            tab(`a2`, { group: agent, movable: true }),
            tab(`o1`, { group: own, movable: true }),
            tab(`o2`, { group: own, movable: true }),
            tab(`opening`, { group: own }),
        ];
        expect(runOf(tabs, `o2`).map((entry) => entry.id)).toEqual([`o1`, `o2`]);
        expect(runOf(tabs, `a1`).map((entry) => entry.id)).toEqual([`a1`, `a2`]);
        expect(runOf(tabs, `opening`)).toEqual([]);
        expect(runOf(tabs, `app`)).toEqual([]);
        expect(runOf(tabs, `nobody`)).toEqual([]);
    });

    test(`pinned tabs trade places among themselves alone`, () => {
        const tabs = [tab(`p1`, { pinned: true, movable: true }), tab(`p2`, { pinned: true, movable: true }), tab(`a`, { movable: true })];
        expect(runOf(tabs, `p2`).map((entry) => entry.id)).toEqual([`p1`, `p2`]);
        expect(runOf(tabs, `a`).map((entry) => entry.id)).toEqual([`a`]);
    });

    test(`a tab among the pinned ones only for the one it is beside is among the others once it is pulled away from that`, () => {
        const beside = tab(`b`, { pinned: true, pinnedBeside: true, movable: true });
        const tabs = [tab(`p`, { pinned: true, movable: true }), beside, tab(`a`, { movable: true })];
        expect(runOf(tabs, `b`).map((entry) => entry.id)).toEqual([`p`, `b`]);
        expect(runOf(tabs, `b`, true).map((entry) => entry.id)).toEqual([`b`, `a`]);
        expect(runOf(tabs, `p`, true).map((entry) => entry.id)).toEqual([`p`, `b`]);
    });
});

test(`tabs that stand as one are round at their ends alone`, () => {
    const tabs = [tab(`a`), tab(`b1`, { split: `7` }), tab(`b2`, { split: `7` }), tab(`b3`, { split: `7` }), tab(`c`)];
    expect(tabs.map((one) => placeInUnit(tabs, one))).toEqual([undefined, `first`, `middle`, `last`, undefined]);
});
