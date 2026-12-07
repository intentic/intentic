import { throttleTrailing } from "../throttleTrailing";

describe(`throttleTrailing`, () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    it(`runs the first call immediately, then at most once per window`, () => {
        const fn = jest.fn();
        const throttled = throttleTrailing(fn, 1000);
        throttled();
        expect(fn).toHaveBeenCalledTimes(1);
        throttled();
        throttled();
        expect(fn).toHaveBeenCalledTimes(1);
        jest.advanceTimersByTime(1000);
        expect(fn).toHaveBeenCalledTimes(2);
    });

    // The reason this is a throttle and not a debounce: the daemon's watcher keeps emitting batches for as long as
    // an upload or a build writes, and a debounce would reset its timer on every one and never fire at all.
    it(`keeps firing through an unending burst instead of starving`, () => {
        const fn = jest.fn();
        const throttled = throttleTrailing(fn, 1000);
        for (let elapsed = 0; elapsed < 5000; elapsed += 250) {
            throttled();
            jest.advanceTimersByTime(250);
        }
        // 20 batches over 5s collapse to the leading run plus one per closing window.
        expect(fn).toHaveBeenCalledTimes(6);
    });

    // An idle workspace keeps no timer alive: a run with nothing after it arms nothing, so nothing wakes to find no work.
    it(`arms no timer for a window nothing lands in`, () => {
        const fn = jest.fn();
        const throttled = throttleTrailing(fn, 1000);
        throttled();
        expect(jest.getTimerCount()).toBe(0);
        jest.advanceTimersByTime(400);
        throttled();
        expect(jest.getTimerCount()).toBe(1);
        // The trailing run comes when the window that began with the first run closes, not a window after the second call.
        jest.advanceTimersByTime(600);
        expect(fn).toHaveBeenCalledTimes(2);
        expect(jest.getTimerCount()).toBe(0);
    });

    // A closed window leaves no timer behind, so an idle stretch doesn't delay the next change.
    it(`runs immediately again once the burst has drained`, () => {
        const fn = jest.fn();
        const throttled = throttleTrailing(fn, 1000);
        throttled();
        jest.advanceTimersByTime(5000);
        expect(fn).toHaveBeenCalledTimes(1);
        throttled();
        expect(fn).toHaveBeenCalledTimes(2);
    });
});
