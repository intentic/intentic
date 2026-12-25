import { formatRunOut, poolPace } from "./usagePace";

// The pace tick reads a pool against its own window: the share of the window still to run is where an even spend would
// have the fill, and only a pool the sandbox has running out before it resets earns words.

const HOUR = 3_600;
const WEEK = 7 * 24 * HOUR;
const NOW = 1_800_000_000_000; // ms
const at = (secondsFromNow: number): number => NOW / 1000 + secondsFromNow;
const weekly = (percent: number, resetsIn: number, extra: Record<string, unknown> = {}) => ({
    periodSeconds: WEEK,
    percent,
    resetsAt: at(resetsIn),
    ...extra,
});

it.each([
    // Two days into a seven-day week: an even spend leaves 5/7.
    [`two days into a week`, weekly(10, 5 * 24 * HOUR), (100 * 5) / 7],
    [`two hours into five`, { periodSeconds: 5 * HOUR, percent: 20, resetsAt: at(3 * HOUR) }, 60],
    [`no reset`, { periodSeconds: WEEK, percent: 30, resetsAt: undefined }, undefined],
    [`no length`, { periodSeconds: undefined, percent: 30, resetsAt: at(HOUR) }, undefined],
    [`a spent pool`, weekly(100, 3 * 24 * HOUR), undefined],
    [`a lapsed reading`, weekly(30, 3 * 24 * HOUR, { lapsedAt: at(-HOUR) }), undefined],
    [`a pool no longer reported`, weekly(30, 3 * 24 * HOUR, { missingSince: at(-HOUR) }), undefined],
    [`a reset further off than one window, a misread length`, weekly(30, WEEK + HOUR), undefined],
    [`a window a minute old`, weekly(1, WEEK - 60), undefined],
])(`marks the share of the window still to run, and nothing where there is no clock to read it against: %s`, (_case, pool, mark) => {
    const drawn = poolPace(pool, NOW)?.mark;
    if (mark === undefined) {
        expect(drawn).toBeUndefined();
    } else {
        expect(drawn).toBeCloseTo(mark);
    }
});

it(`says when the sandbox has the pool running out, and nothing once that instant has gone by`, () => {
    expect(poolPace(weekly(50, 6 * 24 * HOUR, { runsOutAt: at(24 * HOUR) }), NOW)?.runsOutAt).toBe(at(24 * HOUR));
    expect(poolPace(weekly(50, 6 * 24 * HOUR, { runsOutAt: at(-60) }), NOW)?.runsOutAt).toBeUndefined();
});

describe(`formatRunOut`, () => {
    // Local wall clock, as the reader sees it: Thursday, Dec 24 2026, 14:52.
    const now = new Date(2026, 11, 24, 14, 52).getTime();
    const said = (...when: [day: number, hour: number, minute: number]): string => formatRunOut(new Date(2026, 11, ...when).getTime() / 1000, now);

    it(`says an estimate no finer than it is good for`, () => {
        // Ten minutes within three hours, the hour within two days, the day past that, the date past a week.
        expect(said(24, 15, 47)).toBe(`Thu 15:40`);
        expect(said(25, 5, 59)).toBe(`Fri 05:00`);
        expect(said(27, 9, 13)).toBe(`Sun`);
        expect(said(40, 9, 13)).toBe(`Jan 9`);
    });

    it(`never rounds back past now`, () => {
        expect(said(24, 14, 58)).toBe(`Thu 14:58`);
    });
});
