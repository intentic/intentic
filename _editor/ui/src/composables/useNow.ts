import {
    computed,
    effectScope,
    onScopeDispose,
    ref,
    toValue,
    watch,
    type ComputedRef,
    type EffectScope,
    type MaybeRefOrGetter,
    type Ref,
} from "vue";

// One shared wall clock per cadence, not one interval per readout. Live elapsed/countdowns use seconds; relative
// dates use minutes so settled cards are not woken by every running card's tick. Each timer is ref-counted.
//
// A WINDOW NOBODY SEES TICKS NOTHING. Out of sight (a background tab, a minimised window, one the desktop app hid in the
// tray) every clock stands still, and the moment the window is seen again, or focused, each clock still followed reads
// the current instant and runs on from there, so no readout comes back showing the time it went away at. Seen is the
// document's word until the app hands in a better one (followClockVisibility): a Windows webview hidden in the tray
// still reports itself visible. A readout that is read out of sight too (the browser tab's title, a report sent while the
// window is minimised) asks for a clock that keeps ticking there (`whileHidden`), which is never the one the rest share.
//
// A clock of whole minutes ticks at the wall clock's turn of the minute, re-aimed on every tick, so a readout of the time
// of day never shows a minute that has gone and a sleep or a clock change is caught up by the next tick. A finer clock
// keeps the beat it started on: a lone countdown then moves a whole second after it began, not at whatever fraction of a
// second the wall clock stood at.
interface Clock {
    readonly now: Ref<number>;
    readonly intervalMs: number;
    readonly whileHidden: boolean;
    consumers: number;
    ticker: ReturnType<typeof setTimeout> | undefined;
}

// allow(module-state): one wall clock per cadence for the whole window, and one per cadence for what is read out of sight
const clocks = new Map<string, Clock>();
const clockFor = (intervalMs: number, whileHidden: boolean): Clock => {
    const key = `${intervalMs}${whileHidden ? `:hidden` : ``}`;
    const existing = clocks.get(key);
    if (existing !== undefined) {
        return existing;
    }
    const clock: Clock = { now: ref(Date.now()), intervalMs, whileHidden, consumers: 0, ticker: undefined };
    clocks.set(key, clock);
    return clock;
};

const MINUTE_MS = 60_000;

const untilNextTick = ({ intervalMs, now }: Clock): number => (intervalMs % MINUTE_MS === 0 ? intervalMs - (now.value % intervalMs) : intervalMs);

const tick = (clock: Clock): void => {
    clearTimeout(clock.ticker);
    clock.now.value = Date.now();
    // It ticks only while a consumer follows it and, unless that consumer is read out of sight, while the window is seen.
    // allow(product-polling): a readout of elapsed time or a countdown moves with the wall clock, which has no event
    clock.ticker = setTimeout(() => tick(clock), untilNextTick(clock));
};

const halt = (clock: Clock): void => {
    clearTimeout(clock.ticker);
    clock.ticker = undefined;
};

// allow(module-state): whether this window is seen, as its clocks follow it; undefined until the first clock arms
let seen: Readonly<Ref<boolean>> | undefined;
// allow(module-state): the watch on that source, replaced when another is handed in
let following: EffectScope | undefined;
// allow(module-state): the document's own word, made once, for a window nothing better speaks for
let documentSeen: Readonly<Ref<boolean>> | undefined;

const isSeen = (): boolean => seen?.value ?? true;

// Seen again: every clock still followed reads the instant at once and runs on from it. Out of sight: none ticks.
const resumeAll = (): void => {
    for (const clock of clocks.values()) {
        if (clock.consumers > 0) {
            tick(clock);
        }
    }
};
const haltAll = (): void => {
    for (const clock of clocks.values()) {
        if (!clock.whileHidden) {
            halt(clock);
        }
    }
};

const documentVisibility = (): Readonly<Ref<boolean>> => {
    if (documentSeen === undefined) {
        const visible = ref(document.visibilityState === `visible`);
        document.addEventListener(`visibilitychange`, () => (visible.value = document.visibilityState === `visible`));
        // Focus says somebody is looking even where no visibility change came (a timer the browser throttled while the
        // window sat behind others): the clocks read the instant again.
        window.addEventListener(`focus`, () => isSeen() && resumeAll());
        documentSeen = visible;
    }
    return documentSeen;
};

/**
 * Takes the window's visibility from `source` (the editor's onScreen, which also hears the desktop app say a window is in
 * the tray), or from the document's own word when none is given. While it reads false no clock ticks; once it reads true
 * every clock still followed reads the current instant at once and ticks on.
 */
export const followClockVisibility = (source?: Readonly<Ref<boolean>>): void => {
    // No document (a test or a worker without one): nothing says the window is hidden, so every clock keeps ticking.
    if (!(`document` in globalThis)) {
        return;
    }
    const doc = documentVisibility();
    const next = source ?? doc;
    following?.stop();
    seen = next;
    following = effectScope(true);
    following.run(() => watch(next, (shown) => (shown ? resumeAll() : haltAll()), { flush: `sync` }));
    // The new source may say otherwise than the old one did last.
    if (next.value) {
        resumeAll();
    } else {
        haltAll();
    }
};

const arm = (clock: Clock): void => {
    if (seen === undefined) {
        followClockVisibility();
    }
    // A minute clock may have last ticked nearly a minute ago. Starting to follow it must show the current instant,
    // even when another consumer already keeps its timer alive; do not restart that timer and postpone its next tick.
    clock.now.value = Date.now();
    if (clock.consumers++ > 0 || !(isSeen() || clock.whileHidden)) {
        return;
    }
    tick(clock);
};

const disarm = (clock: Clock): void => {
    if (--clock.consumers > 0) {
        return;
    }
    halt(clock);
};

export interface NowOptions {
    /** Keeps ticking while the window is out of sight, for a readout that is read there too (the tab's title). */
    readonly whileHidden?: boolean;
}

export function useNow(active: MaybeRefOrGetter<boolean> = true, intervalMs = 1000, { whileHidden = false }: NowOptions = {}): ComputedRef<number> {
    const clock = clockFor(intervalMs, whileHidden);
    const on = computed(() => toValue(active));
    // Tracked per consumer so a scope dying while inactive doesn't decrement a count it never raised.
    let armed = false;
    // The instant this consumer stopped following. Held so a settled readout keeps the time it settled at instead of
    // jumping to whenever some other consumer last ticked.
    const frozen = ref(clock.now.value);
    watch(
        on,
        (next) => {
            if (next === armed) {
                return;
            }
            armed = next;
            if (next) {
                arm(clock);
                return;
            }
            frozen.value = clock.now.value;
            disarm(clock);
        },
        { immediate: true },
    );
    onScopeDispose(() => {
        if (armed) {
            armed = false;
            disarm(clock);
        }
    });
    // Reads the shared ref only while armed, so the gate binds the DEPENDENCY and not merely the interval. One running
    // card arms the clock for the whole window, and a consumer reading `now` unconditionally was woken once a second
    // by a tick it had asked not to receive — measured as three shell components re-evaluating every second on an
    // otherwise idle board.
    return computed(() => (on.value ? clock.now.value : frozen.value));
}
