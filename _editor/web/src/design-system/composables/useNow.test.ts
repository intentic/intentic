import { effectScope, nextTick, ref, type EffectScope, type MaybeRefOrGetter } from "vue";
import { followClockVisibility, useNow } from "@intentic/ui/async";

// The ref-count is the whole point: one interval per cadence however many readouts are up, none once the last one
// is gone, and a consumer that arms after an idle spell reads a fresh instant rather than the one the clock stopped on.
describe(`useNow`, () => {
    beforeEach(() => {
        jest.useFakeTimers();
        jest.setSystemTime(1_000_000);
    });
    afterEach(() => jest.useRealTimers());

    it(`ticks while a consumer is mounted and stops with the last one`, async () => {
        const scope = effectScope();
        const now = scope.run(() => useNow())!;
        expect(now.value).toBe(1_000_000);

        jest.advanceTimersByTime(2_000);
        expect(now.value).toBe(1_002_000);

        scope.stop();
        jest.advanceTimersByTime(5_000);
        expect(now.value).toBe(1_002_000);
        await nextTick();
    });

    it(`arms and disarms with its active gate, re-stamping on arm`, async () => {
        const active = ref(false);
        const scope = effectScope();
        const now = scope.run(() => useNow(active))!;

        jest.advanceTimersByTime(3_000);
        active.value = true;
        await nextTick();
        // Re-stamped at arm: the 3s that passed while off must not read as a frozen clock.
        expect(now.value).toBe(1_003_000);
        jest.advanceTimersByTime(1_000);
        expect(now.value).toBe(1_004_000);

        active.value = false;
        await nextTick();
        jest.advanceTimersByTime(2_000);
        expect(now.value).toBe(1_004_000);
        scope.stop();
    });
});

// Out of sight nothing ticks, and the moment the window is seen (or focused) every clock still followed reads the instant:
// a reader coming back never sees the time the window went away at.
describe(`useNow out of sight`, () => {
    const scopes: EffectScope[] = [];
    const seen = ref(true);
    const follow = (intervalMs = 1_000, active: MaybeRefOrGetter<boolean> = true) => {
        const scope = effectScope();
        scopes.push(scope);
        return scope.run(() => useNow(active, intervalMs))!;
    };

    beforeEach(() => {
        jest.useFakeTimers();
        jest.setSystemTime(60_000_000);
        seen.value = true;
        followClockVisibility(seen);
    });
    afterEach(() => {
        for (const scope of scopes.splice(0)) {
            scope.stop();
        }
        followClockVisibility();
        jest.useRealTimers();
    });

    it(`stops every clock while hidden and reads the instant at once when seen again`, () => {
        const second = follow();
        const minute = follow(60_000);
        jest.advanceTimersByTime(2_000);
        expect(second.value).toBe(60_002_000);

        seen.value = false;
        expect(jest.getTimerCount()).toBe(0);
        jest.advanceTimersByTime(90_500);
        expect([second.value, minute.value]).toEqual([60_002_000, 60_000_000]);

        seen.value = true;
        expect([second.value, minute.value]).toEqual([60_092_500, 60_092_500]);
        expect(jest.getTimerCount()).toBe(2);
        // On again from the instant: the seconds clock a second on, the minute clock at the minute's turn.
        jest.advanceTimersByTime(1_000);
        expect(second.value).toBe(60_093_500);
        expect(minute.value).toBe(60_092_500);
        jest.advanceTimersByTime(26_500);
        expect(minute.value).toBe(60_120_000);
    });

    it(`ticks a minute clock at the turn of the minute and a seconds clock on its own beat`, () => {
        jest.setSystemTime(60_020_300);
        const minute = follow(60_000);
        const second = follow();
        expect(minute.value).toBe(60_020_300);
        jest.advanceTimersByTime(1_000);
        expect(second.value).toBe(60_021_300);
        jest.advanceTimersByTime(38_699);
        expect(minute.value).toBe(60_020_300);
        jest.advanceTimersByTime(1);
        expect(minute.value).toBe(60_060_000);
        jest.advanceTimersByTime(60_000);
        expect(minute.value).toBe(60_120_000);
        expect(second.value).toBe(60_119_300);
    });
});
