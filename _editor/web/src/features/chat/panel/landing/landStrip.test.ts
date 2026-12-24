import { landStripOf, type LandStripFacts } from "./landStrip";

const DIFF = { files: 4, insertions: 120, deletions: 18 };
const CARD = { id: `brave-otter`, status: `ready`, diff: DIFF } as const;
const READER: LandStripFacts = { canAct: true, streaming: false, elsewhere: false };

it.each<[string, Parameters<typeof landStripOf>[0], Partial<LandStripFacts>, unknown]>([
    [`work waiting on its branch`, CARD, {}, { kind: `ready`, diff: DIFF }],
    [`renames alone, whose diff says nothing`, { ...CARD, diff: { files: 2, insertions: 0, deletions: 0 } }, {}, { kind: `ready`, diff: undefined }],
    [`a land under way`, { ...CARD, status: `landing` }, {}, { kind: `landing` }],
    [`a refused land`, { ...CARD, status: `conflict` }, {}, { kind: `conflict` }],
    [`a running turn`, { ...CARD, status: `running` }, {}, undefined],
    [`landed work`, { ...CARD, status: `landed` }, {}, undefined],
    [`a turn still streaming here`, CARD, { streaming: true }, undefined],
    [`a guest`, CARD, { canAct: false }, undefined],
    [`another box's chat`, CARD, { elsewhere: true }, undefined],
    [`an archived card`, { ...CARD, archivedAt: 1 }, {}, undefined],
    [`a home conversation`, { ...CARD, id: `home-workspace` }, {}, undefined],
    [`a chat with no card`, undefined, {}, undefined],
])(`stands for %s`, (_name, agent, over, expected) => {
    expect(landStripOf(agent, { ...READER, ...over })).toEqual(expected as ReturnType<typeof landStripOf>);
});
