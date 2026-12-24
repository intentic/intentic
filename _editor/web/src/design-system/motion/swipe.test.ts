import { commits, lockAxis, SETTLE, springAt, springPoints, springTiming, velocityTracker } from "@intentic/ui/motion";
import { stubReducedMotion } from "@intentic/ui/testing";

// Pins the arithmetic every swipe on a phone shares (motion/swipe.ts) and the spring a release is played on
// (motion/spring.ts): the page's scroll wins every tie, a finger that paused before lifting was not flicking, a drag past
// an end stretches but never reaches it, a flick commits short of the line and a flick back cancels from past it, and a
// spring starts at the release's speed, ends where it was going, and is instant for a reader who asked for less motion.

describe(`reading a touch`, () => {
    it(`decides nothing inside the slop, and gives a tie to the page's scroll`, () => {
        expect(lockAxis(5, 3)).toBeUndefined();
        expect(lockAxis(-12, 2)).toBe(`x`);
        expect(lockAxis(2, 14)).toBe(`y`);
        // Diagonal: only clearly sideways is a swipe.
        expect(lockAxis(10, 9)).toBe(`y`);
        expect(lockAxis(13, 9)).toBe(`x`);
    });

    it(`measures the release over the last stretch, and a pause before lifting as standing still`, () => {
        const track = velocityTracker();
        // Slow for a long while, then a quick last 60ms: the quick part is the release.
        track.push(0, 0);
        track.push(200, 20);
        track.push(230, 50);
        track.push(260, 80);
        expect(track.velocity(260)).toBeCloseTo(1, 5);
        // The same movement, held still for 80ms before the finger lifts.
        expect(track.velocity(340)).toBe(0);
        track.reset();
        expect(track.velocity(0)).toBe(0);
    });
});

describe(`deciding a release`, () => {
    const extent = 400;

    it(`commits a slow drag past the line and springs back one short of it`, () => {
        expect(commits({ travel: 170, velocity: 0, extent }, 0.4)).toBe(true);
        expect(commits({ travel: 150, velocity: 0, extent }, 0.4)).toBe(false);
    });

    it(`commits a flick well short of the line, and cancels a flick back from past it`, () => {
        expect(commits({ travel: 40, velocity: 0.8, extent }, 0.4)).toBe(true);
        expect(commits({ travel: 220, velocity: -0.6, extent }, 0.4)).toBe(false);
    });

    it(`never commits a twitch, however fast`, () => {
        expect(commits({ travel: 6, velocity: 3, extent }, 0.4)).toBe(false);
    });
});

describe(`the spring`, () => {
    it(`starts where it was let go, ends where it was going, and never passes it when critically damped`, () => {
        for (const velocity of [0, 4, -3]) {
            expect(springAt(SETTLE, velocity, 0)).toBeCloseTo(0, 6);
            const points = springPoints(SETTLE, velocity);
            expect(points[0]).toBe(0);
            expect(points.at(-1)).toBe(1);
            expect(Math.max(...points)).toBeLessThanOrEqual(1.0015);
        }
    });

    it(`is a timing the compositor can play, and nothing at all for a reader who asked for less motion`, () => {
        let restore = stubReducedMotion(false);
        const timing = springTiming(300, 1.2, SETTLE);
        expect(timing.duration).toBeGreaterThan(0);
        expect(timing.duration).toBeLessThan(1200);
        expect(springTiming(0.2, 1, SETTLE).duration).toBe(0);
        restore();
        restore = stubReducedMotion(true);
        expect(springTiming(300, 1.2, SETTLE)).toEqual({ duration: 0, easing: `linear` });
        restore();
    });
});
