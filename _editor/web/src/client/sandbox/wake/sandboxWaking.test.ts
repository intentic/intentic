import { sandboxSummary } from "../../../testing/sandboxSummary";
import { noteAnswered, noteListRead, sandboxWaking } from "./sandboxWaking";
import { closeAllWakeWindows, openWakeWindow, WAKE_FAST_RETRY_MS } from "./wakeWindow";

describe(`sandboxWaking`, () => {
    afterEach(() => {
        closeAllWakeWindows();
        noteListRead(0);
        noteAnswered(`sb-1`, 0);
    });
    const hostedAsleep = sandboxSummary({ id: `sb-1`, hosted: { region: `arn`, warm: true, canRollBack: false, state: `asleep` } });
    const up = sandboxSummary({ id: `sb-1` });
    const offComputer = sandboxSummary({ id: `sb-1`, sleep: { heardAt: `2026-12-03T00:00:00.000Z`, wakeable: false } });

    it(`holds while the list says it sleeps and opening it starts it, from the first paint`, () => {
        expect(sandboxWaking(hostedAsleep, { unavailableSince: undefined }, 0, false)).toBe(true);
        expect(sandboxWaking(hostedAsleep, { unavailableSince: 1_000 }, 1_000 + WAKE_FAST_RETRY_MS - 1, false)).toBe(true);
        expect(sandboxWaking(up, { unavailableSince: 1_000 }, 2_000, false)).toBe(false);
    });

    it(`holds while a machine of ours is on its way up from another window's wake`, () => {
        const starting = sandboxSummary({ id: `sb-1`, hosted: { region: `arn`, warm: true, canRollBack: false, state: `starting` } });
        expect(sandboxWaking(starting, { unavailableSince: 1_000 }, 2_000, false)).toBe(true);
    });

    it(`holds while a wake that found it asleep is still expected`, () => {
        openWakeWindow(`sb-1`, 1_000, true);
        expect(sandboxWaking(up, { unavailableSince: 500 }, 2_000, false)).toBe(true);
        expect(sandboxWaking(up, { unavailableSince: 500 }, 1_000 + WAKE_FAST_RETRY_MS, false)).toBe(false);
    });

    // The toast of 2026-12-27: a sandbox under load missed its heartbeats, the page asked for a wake as it does on every
    // break, the platform took it, and the page said "Waking" over a sandbox that had been up all along.
    it(`does not hold for one that only stopped answering, though its wake was asked for and taken`, () => {
        openWakeWindow(`sb-1`, 1_000, false);
        expect(sandboxWaking(up, { unavailableSince: 500 }, 2_000, false)).toBe(false);
    });

    // The list is read now and then, so the row of a sandbox woken an hour ago may still say it sleeps.
    it(`takes the list's word only from after the sandbox last answered here`, () => {
        noteListRead(1_000);
        noteAnswered(`sb-1`, 5_000);
        expect(sandboxWaking(hostedAsleep, { unavailableSince: 15_000 }, 16_000, false)).toBe(false);
        noteListRead(15_500);
        expect(sandboxWaking(hostedAsleep, { unavailableSince: 15_000 }, 16_000, false)).toBe(true);
    });

    it(`gives way to the diagnosis past the wake's patience, a refused wake, and a computer that is off`, () => {
        expect(sandboxWaking(hostedAsleep, { unavailableSince: 1_000 }, 1_000 + WAKE_FAST_RETRY_MS, false)).toBe(false);
        expect(sandboxWaking(hostedAsleep, { unavailableSince: undefined }, 0, true)).toBe(false);
        openWakeWindow(`sb-1`, 0, true);
        expect(sandboxWaking(offComputer, { unavailableSince: undefined }, 1_000, false)).toBe(false);
        expect(sandboxWaking(undefined, { unavailableSince: undefined }, 1_000, false)).toBe(false);
    });
});
