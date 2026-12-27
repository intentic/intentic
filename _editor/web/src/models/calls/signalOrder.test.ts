import type { LiveSignal } from "@intentic/sandbox-contract/schemas/s2s";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { inOrder, outbox } from "./signalOrder";

// What crosses out of order, twice or not at all is still read in order and once; what is said while a request is under way
// goes in the next.

const said = (seq: number): LiveSignal => ({ kind: `candidate`, from: `a`, to: `b`, seq, candidate: `c${seq}`, mid: `0`, line: 0 });

beforeEach(() => {
    jest.useFakeTimers();
});
afterEach(() => {
    jest.useRealTimers();
});

test(`signals are handed on in the order they were said, each once`, () => {
    const heard: number[] = [];
    const order = inOrder((signal) => heard.push(signal.seq));
    for (const seq of [1, 0, 0, 3, 2, 1, 3]) {
        order.hear(said(seq));
    }
    expect(heard).toEqual([0, 1, 2, 3]);
});

test(`one that never comes holds the rest up for a moment only`, async () => {
    const heard: number[] = [];
    const order = inOrder((signal) => heard.push(signal.seq));
    order.hear(said(0));
    order.hear(said(2));
    order.hear(said(3));
    expect(heard).toEqual([0]);
    await advanceTimersByTimeAsync(4_000);
    expect(heard).toEqual([0, 2, 3]);
    order.hear(said(1));
    expect(heard).toEqual([0, 2, 3]);
});

test(`what is said while a request is under way goes together in the next`, async () => {
    const batches: number[][] = [];
    const doors: (() => void)[] = [];
    const out = outbox((signals) => {
        batches.push(signals.map((signal) => signal.seq));
        return new Promise((resolve) => doors.push(resolve));
    }, () => false);
    out.say(said(0));
    expect(batches).toEqual([]);
    expect(out.take().map((signal) => signal.seq)).toEqual([0]);
    out.open();
    out.say(said(1));
    out.say(said(2));
    out.say(said(3));
    expect(batches).toEqual([[1]]);
    doors[0]?.();
    await advanceTimersByTimeAsync(0);
    expect(batches).toEqual([[1], [2, 3]]);
});

test(`a batch that did not go is sent again, and let go once the call is over`, async () => {
    let tries = 0;
    let gone = false;
    const out = outbox(async () => {
        tries += 1;
        throw new Error(`down`);
    }, () => gone);
    out.open();
    out.say(said(0));
    await advanceTimersByTimeAsync(250 + 1_000);
    expect(tries).toBe(3);
    gone = true;
    await advanceTimersByTimeAsync(2_000);
    expect(tries).toBe(4);
    await advanceTimersByTimeAsync(10_000);
    expect(tries).toBe(4);
});
