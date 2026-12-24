import type { CheckMarker } from "../freshSession";
import { foldStamps, type Stamp, stampMark, stampsOf, stampTone } from "./stamps";

const AT = 1_700_000_000_000;
const check = (over: Partial<CheckMarker> = {}): CheckMarker => ({ kind: `review`, by: `r1`, own: false, state: `clean`, stale: false, ...over });
const stamp = (over: Partial<Stamp>): Stamp => ({ kind: `review`, outcome: `passed`, stale: false, ...over });

it(`stamps only what ran and gave an answer, in one order on every card`, () => {
    expect(stampsOf(undefined, [])).toEqual([]);
    expect(stampsOf({ at: AT, verification: `unproven` }, [])).toEqual([]);
    expect(stampsOf({ at: AT, verification: `no-code`, unviewed: 2 }, [])).toEqual([]);
    expect(stampsOf({ at: AT, verification: `verified`, check: `pnpm test`, unviewed: 0 }, [check({ kind: `test`, state: `done` }), check()])).toMatchObject([
        { kind: `self`, outcome: `passed`, check: `pnpm test`, unviewed: undefined },
        { kind: `review`, outcome: `passed` },
        { kind: `test`, outcome: `done` },
    ]);
    expect(stampsOf({ at: AT, verification: `failing` }, [])[0]?.outcome).toBe(`failed`);
    // A review whose every finding was dealt with passed.
    const tally = (open: number) => stampsOf(undefined, [check({ state: `findings`, findings: 3, open })])[0];
    expect([tally(1), tally(0)]).toMatchObject([{ outcome: `findings`, open: 1 }, { outcome: `passed`, findings: 3 }]);
});

it.each<[string, Partial<Stamp>, string | undefined, string]>([
    [`a pass`, {}, undefined, `text-success`],
    [`a prose answer, which gave no verdict`, { outcome: `done` }, undefined, `text-muted`],
    [`open findings`, { outcome: `findings`, open: 2 }, `2`, `text-warning`],
    [`more findings than fit`, { outcome: `findings`, open: 12 }, `9+`, `text-warning`],
    [`a failure`, { outcome: `failed` }, `!`, `text-danger`],
    [`a failure about work since redone`, { outcome: `failed`, stale: true }, undefined, `text-faint`],
])(`marks %s only when it needs the reader`, (_name, over, mark, tone) => {
    expect([stampMark(stamp(over)), stampTone(stamp(over), false)]).toEqual([mark, tone]);
});

it(`keeps the stamps that need the reader when it folds, in their own order`, () => {
    const [self, reviewed, tested] = [stamp({ kind: `self` }), stamp({ outcome: `findings`, open: 1 }), stamp({ kind: `test`, outcome: `failed` })];
    expect(foldStamps([self, reviewed, tested], 3)).toEqual({ shown: [self, reviewed, tested], folded: 0 });
    expect(foldStamps([self, reviewed, tested], 2)).toEqual({ shown: [reviewed, tested], folded: 1 });
});
