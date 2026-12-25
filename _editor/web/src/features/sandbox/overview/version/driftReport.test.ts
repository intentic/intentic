import { driftAreas, driftGroups } from "./driftReport";

// The hand-written routes are keyed `METHOD /path`, and splitting those on a dot put every one of them in a row of its
// own named after the verb. They belong in the row a reader would look for: the one their path's first segment names.
it(`folds a hand-written route into the area its path names`, () => {
    const [area] = driftAreas({ missing: [`GET /system/sync/changes`], drifted: [`system.terminals`], extra: [] });
    expect(area).toMatchObject({
        key: `system`,
        label: `Terminals and devices`,
        kind: `missing`,
        missing: [`GET /system/sync/changes`],
        drifted: [`system.terminals`],
        count: 2,
    });
});

// The card draws one line per kind, so the kind is said once rather than once per area; an area sits on the line of
// the worst kind it holds, and a kind with nothing in it draws no line at all.
it(`groups the areas into one line per kind, worst kind first`, () => {
    const groups = driftGroups(
        driftAreas({ missing: [`vpn.status`, `git.blame`], drifted: [`git.status`, `agents.list`, `settings.get`], extra: [] }),
    );
    expect(groups.map((group) => [group.kind, group.areas.map((area) => area.key)])).toEqual([
        [`missing`, [`git`, `vpn`]],
        [`drifted`, [`settings`, `agents`]],
    ]);
});
