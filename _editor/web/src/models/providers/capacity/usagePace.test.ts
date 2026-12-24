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

describe(`poolPace`, () => {
    it(`marks the share of the window still to run`, () => {
        // Two days into a seven-day week: an even spend leaves 5/7.
        expect(poolPace(weekly(10, 5 * 24 * HOUR), NOW)?.mark).toBeCloseTo((100 * 5) / 7);
    });

    it(`says when the sandbox has the pool running out, and nothing once that instant has gone by`, () => {
        expect(poolPace(weekly(50, 6 * 24 * HOUR, { runsOutAt: at(24 * HOUR) }), NOW)?.runsOutAt).toBe(at(24 * HOUR));
        expect(poolPace(weekly(50, 6 * 24 * HOUR, { runsOutAt: at(-60) }), NOW)?.runsOutAt).toBeUndefined();
        // Spending ahead of the clock is the tick's to show; without an instant of the sandbox's there are no words.
        expect(poolPace(weekly(50, 6 * 24 * HOUR), NOW)?.runsOutAt).toBeUndefined();
    });

    it(`reads a stated period`, () => {
        // A five-hour window: two hours in, three to run.
        expect(poolPace({ periodSeconds: 5 * HOUR, percent: 20, resetsAt: at(3 * HOUR) }, NOW)?.mark).toBeCloseTo(60);
    });

    it(`draws nothing when there is no clock to read it against`, () => {
        expect(poolPace({ periodSeconds: WEEK, percent: 30, resetsAt: undefined }, NOW)).toBeUndefined();
        expect(poolPace({ periodSeconds: undefined, percent: 30, resetsAt: at(HOUR) }, NOW)).toBeUndefined();
    });

    it(`draws nothing for a spent, lapsed or unreported pool`, () => {
        expect(poolPace(weekly(100, 3 * 24 * HOUR, { runsOutAt: at(HOUR) }), NOW)).toBeUndefined();
        expect(poolPace(weekly(30, 3 * 24 * HOUR, { lapsedAt: at(-HOUR) }), NOW)).toBeUndefined();
        expect(poolPace(weekly(30, 3 * 24 * HOUR, { missingSince: at(-HOUR) }), NOW)).toBeUndefined();
    });

    it(`draws nothing for a reset further off than one window, which means a misread length`, () => {
        expect(poolPace(weekly(30, WEEK + HOUR), NOW)).toBeUndefined();
    });

    it(`leaves the tick off a window minutes old, where it would sit on the bar's end`, () => {
        expect(poolPace(weekly(20, WEEK - 6 * HOUR), NOW)?.mark).toBeGreaterThan(95);
        expect(poolPace(weekly(1, WEEK - 60), NOW)).toBeUndefined();
    });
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
