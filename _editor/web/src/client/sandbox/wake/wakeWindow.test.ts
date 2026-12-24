import { closeAllWakeWindows, closeWakeWindow, openWakeWindow, WAKE_FAST_RETRY_MS, wakePendingFor } from "./wakeWindow";

afterEach(() => {
    closeAllWakeWindows();
});

describe(`the waking window`, () => {
    it(`is pending from the ask until WAKE_FAST_RETRY_MS has passed`, () => {
        openWakeWindow(`sb-1`, 1_000);
        expect(wakePendingFor(`sb-1`, 1_000)).toBe(true);
        expect(wakePendingFor(`sb-1`, 1_000 + WAKE_FAST_RETRY_MS - 1)).toBe(true);
        expect(wakePendingFor(`sb-1`, 1_000 + WAKE_FAST_RETRY_MS)).toBe(false);
    });

    it(`is not moved by a later ask in the same wait`, () => {
        // The failure path asks again every minute the sandbox stays away; that must not keep the fast pace up for good.
        openWakeWindow(`sb-1`, 0);
        openWakeWindow(`sb-1`, 60_000);
        expect(wakePendingFor(`sb-1`, WAKE_FAST_RETRY_MS - 1)).toBe(true);
        expect(wakePendingFor(`sb-1`, WAKE_FAST_RETRY_MS)).toBe(false);
    });

    it(`ends when closed, and a later ask opens a fresh one`, () => {
        openWakeWindow(`sb-1`, 0);
        closeWakeWindow(`sb-1`);
        expect(wakePendingFor(`sb-1`, 1)).toBe(false);
        openWakeWindow(`sb-1`, WAKE_FAST_RETRY_MS);
        expect(wakePendingFor(`sb-1`, WAKE_FAST_RETRY_MS + 1)).toBe(true);
    });
});
