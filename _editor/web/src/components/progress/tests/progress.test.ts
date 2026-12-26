import { elapsedWords, estimatedShare, gaveUp, progressAt, progressShare, progressWords } from "../progress";

const MINUTE = 60_000;

it(`estimates a share that only moves forward and never says the wait is over`, () => {
    const shares = [0, 5_000, 30_000, MINUTE, 60 * MINUTE].map((elapsedMs) => estimatedShare({ elapsedMs, expectedMs: 30_000 }) ?? Number.NaN);
    expect(shares[0]).toBe(0);
    expect(shares).toEqual(shares.toSorted((a, b) => a - b));
    expect(shares.at(-1)).toBeLessThan(1);
    expect([estimatedShare({ elapsedMs: 10_000 }), estimatedShare({ elapsedMs: 10_000, expectedMs: 0 })]).toEqual([undefined, undefined]);
});

it(`draws the work's own count where it keeps one, and the estimate only where it does not`, () => {
    expect(progressShare({ elapsedMs: 1_000, expectedMs: MINUTE, measured: 0.6 })).toBe(0.6);
    expect(progressShare({ elapsedMs: undefined, measured: 1.4 })).toBe(1);
    expect(progressShare({ elapsedMs: MINUTE, expectedMs: MINUTE })).toBe(estimatedShare({ elapsedMs: MINUTE, expectedMs: MINUTE }));
});

it(`counts from when it began to when it ended, or to now while it runs`, () => {
    expect(progressAt({ startedAt: 1_000 }, 4_000).elapsedMs).toBe(3_000);
    expect(progressAt({ startedAt: 1_000, endedAt: 2_000 }, 9_000).elapsedMs).toBe(1_000);
    expect(progressAt({ startedAt: undefined }, 9_000).elapsedMs).toBeUndefined();
});

it(`promises neither the usual length nor a give-up time once each has passed`, () => {
    expect(progressWords({ elapsedMs: 12_000, expectedMs: MINUTE, giveUpMs: 3 * MINUTE })).toEqual({
        elapsed: `12s so far`,
        usual: `usually about 1 minute`,
        giveUp: `If it takes more than 3 minutes, we'll show you what you can do.`,
    });
    expect(progressWords({ elapsedMs: 3 * MINUTE, expectedMs: MINUTE, giveUpMs: 3 * MINUTE })).toMatchObject({
        usual: `longer than the usual 1 minute`,
        giveUp: undefined,
    });
    expect([gaveUp({ elapsedMs: 59_999, giveUpMs: MINUTE }), gaveUp({ elapsedMs: MINUTE, giveUpMs: MINUTE })]).toEqual([false, true]);
    expect([elapsedWords({ elapsedMs: 4_000 }), elapsedWords({ elapsedMs: 65_000 })]).toEqual([undefined, `1m 5s`]);
});
