import { sandboxSummary } from "../../../testing/sandboxSummary";
import { sandboxWaking } from "./sandboxWaking";
import { closeAllWakeWindows, openWakeWindow, WAKE_FAST_RETRY_MS } from "./wakeWindow";

describe(`sandboxWaking`, () => {
    afterEach(() => closeAllWakeWindows());
    const hostedAsleep = sandboxSummary({ id: `sb-1`, hosted: { region: `arn`, warm: true, canRollBack: false, state: `asleep` } });
    const up = sandboxSummary({ id: `sb-1` });
    const offComputer = sandboxSummary({ id: `sb-1`, sleep: { heardAt: `2026-12-03T00:00:00.000Z`, wakeable: false } });

    it(`holds while the list says it sleeps and opening it starts it, from the first paint`, () => {
        expect(sandboxWaking(hostedAsleep, { unavailableSince: undefined }, 0, false)).toBe(true);
        expect(sandboxWaking(hostedAsleep, { unavailableSince: 1_000 }, 1_000 + WAKE_FAST_RETRY_MS - 1, false)).toBe(true);
        expect(sandboxWaking(up, { unavailableSince: 1_000 }, 2_000, false)).toBe(false);
    });

    it(`holds while a wake this browser asked for is still expected`, () => {
        openWakeWindow(`sb-1`, 1_000);
        expect(sandboxWaking(up, { unavailableSince: 500 }, 2_000, false)).toBe(true);
        expect(sandboxWaking(up, { unavailableSince: 500 }, 1_000 + WAKE_FAST_RETRY_MS, false)).toBe(false);
    });

    it(`gives way to the diagnosis past the wake's patience, a refused wake, and a computer that is off`, () => {
        expect(sandboxWaking(hostedAsleep, { unavailableSince: 1_000 }, 1_000 + WAKE_FAST_RETRY_MS, false)).toBe(false);
        expect(sandboxWaking(hostedAsleep, { unavailableSince: undefined }, 0, true)).toBe(false);
        openWakeWindow(`sb-1`, 0);
        expect(sandboxWaking(offComputer, { unavailableSince: undefined }, 1_000, false)).toBe(false);
        expect(sandboxWaking(undefined, { unavailableSince: undefined }, 1_000, false)).toBe(false);
    });
});
