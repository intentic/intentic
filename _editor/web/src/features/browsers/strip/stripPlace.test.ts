// Where a tab under the pointer comes: past a tab, onto it, and out of the ones it stands with.
import { type CarriedBox, reachOnStrip, shiftsFor, standingWith, type Stood } from "./stripPlace";

// Tabs of 100 side by side. `b1` and `b2` stand as one.
const STRIP = [`a`, `b1`, `b2`, `c`, `d`] as const;
type Id = (typeof STRIP)[number];
const unitOf = (id: Id): string => (id === `b2` ? `b1` : id);

const lifted = (ids: readonly Id[], { joins = true, trades = STRIP as readonly Id[] } = {}) => {
    const first = STRIP.indexOf(ids[0] ?? `a`);
    const carried: CarriedBox = { ids, unit: unitOf(ids[0] ?? `a`), offset: first * 100, width: ids.length * 100, from: first };
    const others = STRIP.filter((id) => !ids.includes(id)).map((id): Stood => {
        const unit = unitOf(id);
        return { id, unit, offset: STRIP.indexOf(id) * 100, width: 100, trades: trades.includes(id), joins: joins && unit !== carried.unit };
    });
    // Taken hold of in the middle, unless it is said where the pointer is.
    const reach = (dx: number, pointer = first * 100 + 50 + dx) => reachOnStrip(carried, others, dx, pointer);
    const said = (place: Parameters<typeof standingWith>[2] | undefined): string | undefined => {
        if (place === undefined) {
            return undefined;
        }
        const standing = standingWith(carried, others, place);
        return standing.map(({ id, unit }, at) => `${at === 0 ? `` : standing[at - 1]?.unit === unit ? `+` : ` `}${id}`).join(``);
    };
    return { carried, others, reach, said };
};

describe(`one by itself`, () => {
    const { reach, said } = lifted([`d`]);

    it(`is on the tab it covers a third of, at the side it came from, and past it once it covers it`, () => {
        expect([-30, -40, -79].map((dx) => said(reach(dx).onto))).toEqual([undefined, `a b1+b2 c+d`, `a b1+b2 c+d`]);
        expect([-79, -81].map((dx) => said(reach(dx).place))).toEqual([`a b1+b2 c d`, `a b1+b2 d c`]);
    });

    it(`goes past a tab it is thrown halfway over, as with none to join`, () => {
        expect([-45, -55].map((dx) => said(reach(dx).thrown))).toEqual([`a b1+b2 c d`, `a b1+b2 d c`]);
    });

    it(`comes next to whichever of a few the pointer is on, and never between them in passing`, () => {
        expect(said(reach(-140, 310).onto)).toBe(`a b1+b2+d c`);
        expect(said(reach(-140, 250).onto)).toBe(`a b1+b2+d c`);
        expect(said(reach(-220, 150).onto)).toBe(`a b1+d+b2 c`);
        expect([-220, -281].map((dx) => said(reach(dx).place))).toEqual([`a b1+b2 d c`, `a d b1+b2 c`]);
    });

    it(`trades places at half where it can join none`, () => {
        const alone = lifted([`d`], { joins: false });
        expect([-49, -51].map((dx) => alone.said(alone.reach(dx).place))).toEqual([`a b1+b2 c d`, `a b1+b2 d c`]);
        expect(alone.reach(-60).onto).toBeUndefined();
    });

    it(`is joined with one it trades no places with where the pointer is on that`, () => {
        // As a pinned tab is for one that is not.
        const over = lifted([`c`], { trades: [`b1`, `b2`, `c`, `d`] });
        expect(over.said(over.reach(-300).onto)).toBe(`a+c b1+b2 d`);
        expect(over.said(over.reach(-300).place)).toBe(`a c b1+b2 d`);
    });
});

describe(`one of a few that stand as one`, () => {
    const { reach, said } = lifted([`b1`]);

    it(`is still of them a little out of its place, changes places among them, and is out once pulled further`, () => {
        expect([-20, 20, 60, 120].map((dx) => said(reach(dx).place))).toEqual([`a b1+b2 c d`, `a b1+b2 c d`, `a b2+b1 c d`, `a b2+b1 c d`]);
        expect([-25, 125].map((dx) => said(reach(dx).place))).toEqual([`a b1 b2 c d`, `a b2 b1 c d`]);
    });

    it(`is among those it trades places with at once, out of one that is not of them`, () => {
        // Beside a pinned one, with another pinned one after it.
        const out = lifted([`b2`], { trades: [`b2`, `d`] });
        expect([-130, 30, 190].map((dx) => out.said(out.reach(dx).place))).toEqual([`a b1 c b2 d`, `a b1 c b2 d`, `a b1 c d b2`]);
    });

    it(`joins another on its way out of them, and is thrown past it`, () => {
        expect(said(reach(-40).onto)).toBe(`a+b1 b2 c d`);
        expect(said(reach(-60).thrown)).toBe(`b1 a b2 c d`);
    });
});

it(`has the others stand aside for it, and its own place beside them`, () => {
    const { carried, others } = lifted([`a`]);
    const { own, aside } = shiftsFor(carried, others, { at: 3 });
    expect([own, [...aside]]).toEqual([
        300,
        [
            [`b1`, -100],
            [`b2`, -100],
            [`c`, -100],
            [`d`, 0],
        ],
    ]);
    const back = lifted([`d`]);
    expect(shiftsFor(back.carried, back.others, { at: 0 }).own).toBe(-400);
    expect(shiftsFor(back.carried, back.others, { at: 4 }).own).toBe(0);
});
