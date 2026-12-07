import { computed, nextTick, watchEffect } from "vue";
import { receiveDesktopShown } from "../../../workbench/window/onScreen";
import { verdictNow } from "./verdictClock";

const MINUTE_MS = 60_000;

it(`stands still while the window is out of sight, and reads the clock again the moment it is back`, async () => {
    jest.useFakeTimers();
    try {
        const reads: number[] = [];
        const verdict = computed(() => verdictNow());
        const stop = watchEffect(() => void reads.push(verdict.value), { flush: `sync` });
        expect(jest.getTimerCount()).toBe(1);

        // Nothing held names an instant: it moves a minute on, a moment past.
        jest.advanceTimersByTime(MINUTE_MS + 1_000);
        expect(reads).toHaveLength(2);

        receiveDesktopShown(false);
        await nextTick();
        expect(jest.getTimerCount()).toBe(0);
        jest.advanceTimersByTime(60 * MINUTE_MS);
        expect(reads).toHaveLength(2);

        receiveDesktopShown(true);
        await nextTick();
        expect(reads).toHaveLength(3);
        expect(reads.at(-1)).toBe(Date.now());
        expect(jest.getTimerCount()).toBe(1);
        stop();
    } finally {
        receiveDesktopShown(true);
        jest.useRealTimers();
    }
});
