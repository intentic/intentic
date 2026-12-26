import { newsHold, STANDS_MS } from "./newsHold";
import { NO_ITEMS, newsItemsBetween, type TabFrame } from "../../workbench/browser-tab/tabSignal";

const frame = (over: Partial<TabFrame> = {}): TabFrame => ({ asks: new Map([[`box`, new Set()]]), working: new Set(), settled: new Set(), landing: new Set(), ...over });
const working = frame({ working: new Set([`box/a`]) });
const settled = frame({ settled: new Set([`box/a`]) });
const landing = frame({ settled: new Set([`box/a`]), landing: new Set([`box/a`]) });
const asking = frame({ asks: new Map([[`box`, new Set([`a`])]]) });

// The hold after these readings, a second apart, and when the last of them came.
const held = (...frames: readonly TabFrame[]) => {
    const hold = newsHold();
    frames.forEach((after, at) => hold.read(newsItemsBetween(frames[at - 1], after), after, at * 1_000));
    return { hold, last: (frames.length - 1) * 1_000 };
};

it(`tells a finish once it has stood, and once`, () => {
    const { hold, last } = held(working, settled);
    expect(hold.next(settled)).toBe(last + STANDS_MS.finished);
    expect(hold.take(settled, last + STANDS_MS.finished - 1)).toEqual(NO_ITEMS);
    expect(hold.take(settled, last + STANDS_MS.finished)).toEqual({ asked: [], finished: [`box/a`] });
    expect(hold.take(settled, last + STANDS_MS.finished)).toEqual(NO_ITEMS);
    expect(hold.next(settled)).toBeUndefined();
});

it(`says nothing of a turn that another one followed at once`, () => {
    const { hold } = held(working, settled, working);
    expect(hold.next(working)).toBeUndefined();
    expect(hold.take(working, Number.MAX_SAFE_INTEGER)).toEqual(NO_ITEMS);
});

it(`tells a turn whose closing asked something as the ask alone`, () => {
    const { hold } = held(working, settled, asking);
    expect(hold.take(asking, Number.MAX_SAFE_INTEGER)).toEqual({ asked: [{ source: `box`, key: `a` }], finished: [] });
});

it(`says nothing of an ask answered by itself, nor of one in a sandbox switched away from`, () => {
    expect(held(working, asking, working).hold.next(working)).toBeUndefined();
    const elsewhere = frame({ asks: new Map([[`other`, new Set([`a`])]]) });
    expect(held(working, asking, elsewhere).hold.next(elsewhere)).toBeUndefined();
});

it(`waits out a land under way, whose verdict says what the turn came to`, () => {
    const { hold } = held(working, landing);
    expect(hold.next(landing)).toBeUndefined();
    expect(hold.take(landing, 60_000)).toEqual(NO_ITEMS);
    expect(hold.take(settled, 60_000)).toEqual({ asked: [], finished: [`box/a`] });
});

it(`lets go of everything once the reader is back`, () => {
    const { hold } = held(working, settled);
    hold.clear();
    expect(hold.next(settled)).toBeUndefined();
});
