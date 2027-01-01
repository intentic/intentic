// What a strip keeps as it is while the pointer that closed a tab is on it.
import { type Closing, keptAfter, useStripKept } from "./stripKept";

const AT_START = { at: 0, shown: 600, all: 600 };
const AS_THEY_WERE: (readonly [string, number])[] = [
    [`a`, 100],
    [`b`, 100],
];
const closing = (more: Partial<Closing> = {}): Closing => ({
    widths: new Map([
        [`a`, 100],
        [`b`, 100],
    ]),
    lost: 100,
    last: false,
    scroll: AT_START,
    ...more,
});
const widthsOf = (kept: ReturnType<typeof keptAfter> | undefined): (readonly [string, number])[] => [...(kept?.widths ?? [])];

test(`the tabs stay as wide as they are; those before the last one share its room, so that the × at the end stays there`, () => {
    expect(widthsOf(keptAfter(closing()))).toEqual([
        [`a`, 100],
        [`b`, 100],
    ]);
    expect(widthsOf(keptAfter(closing({ last: true })))).toEqual([
        [`a`, 150],
        [`b`, 150],
    ]);
    // The only one there was.
    expect(widthsOf(keptAfter(closing({ widths: new Map(), last: true })))).toEqual([]);
});

test(`a strip scrolled to its end stays where it is, and however many are closed it is no further than that`, () => {
    // 1000 of tabs, the last 600 in sight.
    const first = keptAfter(closing({ scroll: { at: 400, shown: 600, all: 1000 } }));
    expect(first.room).toBe(100);
    // What it was let scroll further by is no tab's.
    expect(keptAfter(closing({ scroll: { at: 400, shown: 600, all: 1000 } }), first).room).toBe(200);
    expect(keptAfter(closing({ scroll: { at: 100, shown: 600, all: 1000 } })).room).toBe(0);
    expect(keptAfter(closing()).room).toBe(0);
});

test(`only a close by hand keeps anything, once its tab is gone, until the pointer leaves or another tab opens`, () => {
    const strip = useStripKept([`a`, `b`, `c`, `d`], () => closing());
    strip.closes(`b`, false);
    strip.stands([`a`, `c`, `d`]);
    expect(strip.kept.value).toBeUndefined();

    strip.closes(`c`, true);
    // Its page asks first; the strip is said again meanwhile.
    strip.stands([`a`, `c`, `d`]);
    expect(strip.kept.value).toBeUndefined();
    strip.stands([`a`, `d`]);
    expect(widthsOf(strip.kept.value)).toEqual(AS_THEY_WERE);
    strip.letGo();
    expect(strip.kept.value).toBeUndefined();

    strip.closes(`a`, true);
    strip.stands([`d`]);
    expect(widthsOf(strip.kept.value)).toEqual(AS_THEY_WERE);
    strip.stands([`d`, `e`]);
    expect(strip.kept.value).toBeUndefined();
});
