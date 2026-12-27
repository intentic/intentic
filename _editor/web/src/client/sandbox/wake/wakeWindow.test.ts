import { closeAllWakeWindows, closeWakeWindow, openWakeWindow, sleeperWakingFor, WAKE_FAST_RETRY_MS, wakePendingFor } from "./wakeWindow";

afterEach(() => {
    closeAllWakeWindows();
});

describe(`the waking window`, () => {
    it(`is pending from the ask until WAKE_FAST_RETRY_MS has passed`, () => {
        openWakeWindow(`sb-1`, 1_000, true);
        expect(wakePendingFor(`sb-1`, 1_000)).toBe(true);
        expect(wakePendingFor(`sb-1`, 1_000 + WAKE_FAST_RETRY_MS - 1)).toBe(true);
        expect(wakePendingFor(`sb-1`, 1_000 + WAKE_FAST_RETRY_MS)).toBe(false);
    });

    it(`is not moved by a later ask in the same wait`, () => {
        // The failure path asks again every minute the sandbox stays away; that must not keep the fast pace up for good.
        openWakeWindow(`sb-1`, 0, true);
        openWakeWindow(`sb-1`, 60_000, true);
        expect(wakePendingFor(`sb-1`, WAKE_FAST_RETRY_MS - 1)).toBe(true);
        expect(wakePendingFor(`sb-1`, WAKE_FAST_RETRY_MS)).toBe(false);
    });

    it(`ends when closed, and a later ask opens a fresh one`, () => {
        openWakeWindow(`sb-1`, 0, true);
        closeWakeWindow(`sb-1`);
        expect(wakePendingFor(`sb-1`, 1)).toBe(false);
        openWakeWindow(`sb-1`, WAKE_FAST_RETRY_MS, true);
        expect(wakePendingFor(`sb-1`, WAKE_FAST_RETRY_MS + 1)).toBe(true);
    });

    // A page asks whenever its stream breaks: a sandbox that never slept is expected back, and is not waking.
    it(`is a sleeper's only once an ask found it asleep, and stays one through the asks that find it starting`, () => {
        openWakeWindow(`sb-1`, 0, false);
        expect({ pending: wakePendingFor(`sb-1`, 1), waking: sleeperWakingFor(`sb-1`, 1) }).toEqual({ pending: true, waking: false });
        openWakeWindow(`sb-1`, 120_000, true);
        openWakeWindow(`sb-1`, 180_000, false);
        expect(sleeperWakingFor(`sb-1`, 180_001)).toBe(true);
        // Its wake began with the ask that found it asleep.
        expect(sleeperWakingFor(`sb-1`, 120_000 + WAKE_FAST_RETRY_MS - 1)).toBe(true);
        expect(sleeperWakingFor(`sb-1`, 120_000 + WAKE_FAST_RETRY_MS)).toBe(false);
    });
});
