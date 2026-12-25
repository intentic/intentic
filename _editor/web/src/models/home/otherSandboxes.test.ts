import type { AttentionReading } from "./homeFacts";
import { clusterOf, MAKING_SLOT_ID, type OtherBox } from "./otherSandboxes";

const box = (id: string, tier = `owner`): OtherBox => ({ id, name: id.toUpperCase(), tier });
const none = new Map<string, AttentionReading>();

describe(`clusterOf`, () => {
    it(`moves a sandbox that needs the reader ahead, so the overflow never hides it`, () => {
        const readings = new Map<string, AttentionReading>([[`e`, { needsYou: 2, unreachable: false }]]);
        const cluster = clusterOf([box(`b`), box(`c`), box(`d`), box(`e`)], undefined, readings);
        expect({ ids: cluster.slots.map((slot) => slot.id), more: cluster.more, needing: cluster.needing }).toEqual({
            ids: [`e`, `b`],
            more: 2,
            needing: 1,
        });
    });

    describe(`the sandbox Home is making`, () => {
        it(`is a circle even when the sandbox the shell is inside is the only other one, so the way back to it stands`, () => {
            const cluster = clusterOf([box(`a`)], `a`, none, [], { making: { id: undefined, name: `New`, state: `running` } });
            expect(cluster.slots).toEqual([expect.objectContaining({ id: MAKING_SLOT_ID, name: `New`, making: `running` })]);
            expect(cluster.names).toEqual([`New`]);
        });

        it(`is drawn once, as the sandbox being made, once the list has its row`, () => {
            const cluster = clusterOf([box(`a`), box(`n`)], `a`, none, [], { making: { id: `n`, name: `N`, state: `opening` } });
            expect(cluster.slots.map((slot) => [slot.id, slot.making])).toEqual([[`n`, `opening`]]);
        });

        it(`is not drawn inside itself`, () => {
            expect(clusterOf([box(`n`)], `n`, none, [], { making: { id: `n`, name: `N`, state: `opening` } }).slots).toEqual([]);
        });
    });
});

describe(`a few other places, each a tile of its own`, () => {
    const ids = (spread: readonly { id: string }[] | undefined) => spread?.map((slot) => slot.id);

    it(`spreads up to three, and folds past three`, () => {
        expect(ids(clusterOf([box(`a`), box(`b`), box(`c`), box(`d`)], `a`, none).spread)).toEqual([`b`, `c`, `d`]);
        expect(clusterOf([box(`a`), box(`b`), box(`c`), box(`d`), box(`e`)], `a`, none).spread).toBeUndefined();
    });

    it(`counts This computer as one of the other places`, () => {
        expect(ids(clusterOf([box(`a`), box(`b`), box(`c`)], `a`, none, [], { thisComputer: true }).spread)).toEqual([`b`, `c`]);
        expect(clusterOf([box(`a`), box(`b`), box(`c`), box(`d`)], `a`, none, [], { thisComputer: true }).spread).toBeUndefined();
    });

    it(`keeps the rail's own order, never moving a tile ahead for what waits there, the one being made last`, () => {
        const readings = new Map<string, AttentionReading>([[`d`, { needsYou: 2, unreachable: false }]]);
        const spread = clusterOf([box(`b`), box(`c`)], undefined, readings, [], { making: { id: `n`, name: `New`, state: `running` } }).spread;
        expect(ids(spread)).toEqual([`b`, `c`, `n`]);
        expect(ids(clusterOf([box(`b`), box(`d`)], undefined, readings).spread)).toEqual([`b`, `d`]);
    });
});
