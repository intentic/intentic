import { throttleTrailing } from "../throttleTrailing";

beforeEach(() => void jest.useFakeTimers());
afterEach(() => void jest.useRealTimers());

// A throttle and not a debounce: the daemon's watcher keeps emitting batches for as long as an upload or a build writes,
// and a debounce would reset its timer on every one and never fire at all.
it(`runs at once, then once per window through an unending burst`, () => {
    const fn = jest.fn();
    const throttled = throttleTrailing(fn, 1000);
    throttled();
    expect(fn).toHaveBeenCalledTimes(1);
    for (let elapsed = 0; elapsed < 5000; elapsed += 250) {
        throttled();
        jest.advanceTimersByTime(250);
    }
    expect(fn).toHaveBeenCalledTimes(6);
});

// An idle workspace keeps no timer alive, and the change after a quiet spell runs at once.
it(`arms a timer only for a window something landed in, closing when that window does`, () => {
    const fn = jest.fn();
    const throttled = throttleTrailing(fn, 1000);
    throttled();
    expect(jest.getTimerCount()).toBe(0);
    jest.advanceTimersByTime(400);
    throttled();
    jest.advanceTimersByTime(600);
    expect([fn.mock.calls.length, jest.getTimerCount()]).toEqual([2, 0]);
    jest.advanceTimersByTime(5000);
    throttled();
    expect(fn).toHaveBeenCalledTimes(3);
});
