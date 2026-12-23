import "@intentic/testing/dom";
import { learnWake, paceOf, UNLEARNED, wakePace } from "./wakePace";

// A sandbox on the reader's own computer is back in seconds and a hosted one in twenty, so each is timed against its own
// last wakes in this browser rather than one figure for both.
describe(`how long a sandbox takes to wake`, () => {
    beforeEach(() => localStorage.clear());

    it(`is its lane's until one has been seen, then the middle of its last few`, () => {
        expect(wakePace(`sb-1`, `own`)).toEqual(UNLEARNED.own);
        for (const ms of [4_000, 60_000, 5_000]) {
            learnWake(`sb-1`, ms);
        }
        expect(wakePace(`sb-1`, `own`).expectedMs).toBe(5_000);
        expect(wakePace(`sb-2`, `hosted`)).toEqual(UNLEARNED.hosted);
    });

    it(`forgets the older ones`, () => {
        for (const ms of [90_000, 90_000, 90_000, 6_000, 6_000, 6_000, 6_000, 6_000]) {
            learnWake(`sb-1`, ms);
        }
        expect(wakePace(`sb-1`, `own`).expectedMs).toBe(6_000);
    });

    it(`learns nothing from one that was over before it began, or that went wrong`, () => {
        learnWake(`sb-1`, 120);
        learnWake(`sb-1`, 20 * 60_000);
        expect(wakePace(`sb-1`, `own`)).toEqual(UNLEARNED.own);
    });

    it(`is late at twice its length, and never within a few seconds of it`, () => {
        expect(paceOf([5_000], `own`).lateMs).toBe(13_000);
        expect(paceOf([30_000], `hosted`).lateMs).toBe(60_000);
    });
});
