import { SealedDeadlineError, sealedDeadline } from "./sealed-deadline.js";

// The clock every sealed request runs under: deadline and cancel stop the call alike, and only the deadline names itself.

const never = new AbortController().signal;

beforeEach(() => void jest.useFakeTimers());
afterEach(() => void jest.useRealTimers());

test("a deadline that passes stops the call and names itself in every failure, by the figure it was given", () => {
    const stop = jest.fn();
    const deadline = sealedDeadline(never, 90_000, stop, 20_000);
    jest.advanceTimersByTime(89_999);
    expect([stop.mock.calls.length, deadline.expired()]).toEqual([0, false]);
    jest.advanceTimersByTime(1);
    expect([stop.mock.calls.length, deadline.expired()]).toEqual([1, true]);

    const torn = new Error("socket hang up");
    const claimed = deadline.claim(torn) as Error;
    expect(claimed.message).toBe("the model did not answer within 20s");
    expect(claimed.cause).toBe(torn);
    // Typed, so a helper's chain can tell a slow answer from a model that cannot serve (role-model.ts).
    expect(claimed).toBeInstanceOf(SealedDeadlineError);
    expect(deadline.unanswered()).toBeInstanceOf(SealedDeadlineError);
});

test.each(["before the deadline is made", "after"])("a cancel given %s stops the call without the deadline claiming what it threw", (when) => {
    const stop = jest.fn();
    const caller = new AbortController();
    if (when !== "after") {
        caller.abort();
    }
    const deadline = sealedDeadline(caller.signal, 60_000, stop);
    caller.abort();
    expect(stop).toHaveBeenCalledTimes(1);

    const torn = new Error("aborted");
    expect(deadline.claim(torn)).toBe(torn);
    expect(deadline.unanswered()).not.toBeInstanceOf(SealedDeadlineError);
});

test("a released deadline stops nothing, whatever fires after it", () => {
    const stop = jest.fn();
    const caller = new AbortController();
    const deadline = sealedDeadline(caller.signal, 5, stop);
    deadline.release();
    caller.abort();
    jest.advanceTimersByTime(20);
    expect([stop.mock.calls.length, deadline.expired()]).toEqual([0, false]);
});
