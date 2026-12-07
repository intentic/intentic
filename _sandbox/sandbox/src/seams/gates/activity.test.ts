import { activityCell, anyActive, whileActive } from "./activity.js";

test("a cell tells its listeners only when its value changes", () => {
    const cell = activityCell();
    const heard = jest.fn();
    const stop = cell.onChange(heard);
    cell.set(false);
    cell.set(true);
    cell.set(true);
    expect([cell.active(), heard.mock.calls.length]).toEqual([true, 1]);
    stop();
    cell.set(false);
    expect(heard).toHaveBeenCalledTimes(1);
});

test("any of several holds while one does, and is told only when that answer changes", () => {
    const working = activityCell();
    const present = activityCell();
    const either = anyActive(working, present);
    const heard = jest.fn();
    either.onChange(heard);
    working.set(true);
    // Still active: a second reason coming and the first going say nothing.
    present.set(true);
    working.set(false);
    expect([either.active(), heard.mock.calls.length]).toEqual([true, 1]);
    present.set(false);
    expect([either.active(), heard.mock.calls.length]).toEqual([false, 2]);
});

test("what runs while an activity holds starts with it, stops with it, and stops for good on the unsubscribe", () => {
    const busy = activityCell(true);
    const stopped = jest.fn();
    const start = jest.fn(() => stopped);
    const unsubscribe = whileActive(busy, start);
    expect([start.mock.calls.length, stopped.mock.calls.length]).toEqual([1, 0]);
    busy.set(false);
    busy.set(true);
    expect([start.mock.calls.length, stopped.mock.calls.length]).toEqual([2, 1]);
    unsubscribe();
    busy.set(false);
    busy.set(true);
    expect([start.mock.calls.length, stopped.mock.calls.length]).toEqual([2, 2]);
});
