import { effectScope, nextTick, ref, watchEffect, type EffectScope, type MaybeRefOrGetter } from "vue";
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

    it(`shares one clock across consumers and keeps it while any survives`, () => {
        const first = effectScope();
        const second = effectScope();
        const a = first.run(() => useNow())!;
        const b = second.run(() => useNow())!;
        // Not one object: each consumer gets its own gated view, so a disarmed one isn't woken by an armed one's
        // tick (see below). Sharing means they read the same instant off one interval, which is what this asserts.
        expect([a.value, b.value]).toEqual([1_000_000, 1_000_000]);

        first.stop();
        jest.advanceTimersByTime(1_000);
        expect([a.value, b.value]).toEqual([1_001_000, 1_001_000]);

        second.stop();
        jest.advanceTimersByTime(1_000);
        expect(b.value).toBe(1_001_000);
    });

    // The gate has to bind the DEPENDENCY, not merely the interval: one running card arms the shared clock for the
    // whole window, and a consumer reading the raw ref was then invalidated once a second by a tick it had asked not
    // to receive — measured as three shell components re-evaluating every second on an idle board.
    it(`leaves a disarmed consumer untouched while another consumer ticks`, async () => {
        const live = effectScope();
        const idle = effectScope();
        const watcher = effectScope();
        live.run(() => useNow());
        const off = idle.run(() => useNow(false))!;

        let woken = 0;
        watcher.run(() =>
            watchEffect(() => {
                void off.value;
                woken += 1;
            }),
        );
        await nextTick();
        expect(woken).toBe(1);

        jest.advanceTimersByTime(3_000);
        await nextTick();

        // Three ticks of the shared clock, none of them this consumer's business.
        expect(woken).toBe(1);
        expect(off.value).toBe(1_000_000);
        watcher.stop();
        idle.stop();
        live.stop();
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

    it(`a scope dying while inactive leaves the count alone`, async () => {
        const active = ref(false);
        const gated = effectScope();
        gated.run(() => useNow(active));

        const steady = effectScope();
        const now = steady.run(() => useNow())!;
        expect(now.value).toBe(1_000_000);

        gated.stop();
        jest.advanceTimersByTime(1_000);
        expect(now.value).toBe(1_001_000);
        steady.stop();
        await nextTick();
    });
});

describe(`useNow cadences`, () => {
    const scopes: EffectScope[] = [];
    const follow = (active: MaybeRefOrGetter<boolean> = true, intervalMs = 60_000) => {
        const scope = effectScope();
        scopes.push(scope);
        return { scope, now: scope.run(() => useNow(active, intervalMs))! };
    };

    beforeEach(() => {
        jest.useFakeTimers();
        jest.setSystemTime(60_000_000);
    });
    afterEach(() => {
        for (const scope of scopes.splice(0)) {
            scope.stop();
        }
        jest.useRealTimers();
    });

    it(`shares one minute timer and retires it with its last consumer`, () => {
        const first = follow();
        const second = follow();
        expect(jest.getTimerCount()).toBe(1);
        expect([first.now.value, second.now.value]).toEqual([60_000_000, 60_000_000]);

        first.scope.stop();
        jest.advanceTimersByTime(60_000);
        expect(second.now.value).toBe(60_060_000);
        expect(jest.getTimerCount()).toBe(1);

        second.scope.stop();
        expect(jest.getTimerCount()).toBe(0);
    });

    it(`does not wake minute consumers on the second clock's ticks`, async () => {
        const minute = follow();
        const second = follow(true, 1_000);
        let reads = 0;
        minute.scope.run(() => watchEffect(() => {
            void minute.now.value;
            reads += 1;
        }));
        expect(jest.getTimerCount()).toBe(2);

        jest.advanceTimersByTime(59_000);
        await nextTick();
        expect(second.now.value).toBe(60_059_000);
        expect(minute.now.value).toBe(60_000_000);
        expect(reads).toBe(1);

        jest.advanceTimersByTime(1_000);
        await nextTick();
        expect(minute.now.value).toBe(60_060_000);
        expect(reads).toBe(2);
    });

    it(`refreshes a new consumer even while the shared minute timer is already running`, () => {
        const first = follow();
        jest.advanceTimersByTime(59_000);
        expect(first.now.value).toBe(60_000_000);

        const second = follow();
        expect([first.now.value, second.now.value]).toEqual([60_059_000, 60_059_000]);
        expect(jest.getTimerCount()).toBe(1);

        jest.advanceTimersByTime(1_000);
        expect(second.now.value).toBe(60_060_000);
    });

    it(`refreshes on rearming and freezes when disarmed without retiring another consumer's timer`, async () => {
        const active = ref(false);
        const gated = follow(active);
        const steady = follow();
        jest.advanceTimersByTime(30_000);
        active.value = true;
        await nextTick();
        expect(gated.now.value).toBe(60_030_000);
        expect(jest.getTimerCount()).toBe(1);

        active.value = false;
        await nextTick();
        jest.advanceTimersByTime(30_000);
        expect(gated.now.value).toBe(60_030_000);
        expect(steady.now.value).toBe(60_060_000);

        gated.scope.stop();
        expect(jest.getTimerCount()).toBe(1);
        steady.scope.stop();
        expect(jest.getTimerCount()).toBe(0);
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

    it(`a consumer arming out of sight reads the instant but starts no timer until the window is seen`, () => {
        seen.value = false;
        const now = follow();
        expect(now.value).toBe(60_000_000);
        expect(jest.getTimerCount()).toBe(0);

        jest.advanceTimersByTime(5_000);
        seen.value = true;
        expect(now.value).toBe(60_005_000);
        jest.advanceTimersByTime(1_000);
        expect(now.value).toBe(60_006_000);
    });

    it(`leaves a clock nobody follows alone when the window comes back`, () => {
        follow(1_000, false);
        seen.value = false;
        seen.value = true;
        expect(jest.getTimerCount()).toBe(0);
    });

    it(`keeps a clock read out of sight ticking while the rest stand still`, () => {
        const shown = follow();
        const scope = effectScope();
        scopes.push(scope);
        const title = scope.run(() => useNow(true, 1_000, { whileHidden: true }))!;
        seen.value = false;
        expect(jest.getTimerCount()).toBe(1);
        jest.advanceTimersByTime(3_000);
        expect([shown.value, title.value]).toEqual([60_000_000, 60_003_000]);

        scope.stop();
        expect(jest.getTimerCount()).toBe(0);
    });

    it(`re-reads the instant when the window is focused`, () => {
        const minute = follow(60_000);
        jest.advanceTimersByTime(20_000);
        expect(minute.value).toBe(60_000_000);
        window.dispatchEvent(new Event(`focus`));
        expect(minute.value).toBe(60_020_000);
        expect(jest.getTimerCount()).toBe(1);
        jest.advanceTimersByTime(40_000);
        expect(minute.value).toBe(60_060_000);
    });

    it(`follows the document's own word when no source is handed in`, () => {
        followClockVisibility();
        const now = follow();
        const say = (state: DocumentVisibilityState): void => {
            Object.defineProperty(document, `visibilityState`, { configurable: true, get: () => state });
            document.dispatchEvent(new Event(`visibilitychange`));
        };
        try {
            say(`hidden`);
            expect(jest.getTimerCount()).toBe(0);
            jest.advanceTimersByTime(3_000);
            expect(now.value).toBe(60_000_000);
            say(`visible`);
            expect(now.value).toBe(60_003_000);
            expect(jest.getTimerCount()).toBe(1);
        } finally {
            Reflect.deleteProperty(document, `visibilityState`);
        }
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
