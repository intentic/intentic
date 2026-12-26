import { createPhoneLeases, IDLE_MS, type PhoneBusy, type PhoneLeases, PLACE_MS, SHARED_MS, WAIT_MS } from "./phone-leases.js";

// One phone and whose turn it is, on a clock the test moves: a minute here is no time at all.

const MINUTE = 60_000;
let clock: number;
let timers: { readonly at: number; readonly run: () => void }[];
let leases: PhoneLeases;

const settle = async (): Promise<void> => {
    for (let turn = 0; turn < 10; turn++) {
        await Promise.resolve();
    }
};

// Moves the clock, firing what falls due on the way at its own time.
const pass = async (ms: number): Promise<void> => {
    const to = clock + ms;
    for (;;) {
        await settle();
        const next = timers.filter((timer) => timer.at <= to).toSorted((a, b) => a.at - b.at)[0];
        if (next === undefined) {
            break;
        }
        clock = Math.max(clock, next.at);
        timers = timers.filter((timer) => timer !== next);
        next.run();
    }
    clock = to;
    await settle();
};

const take = (conversationId: string, more: { readonly serial?: string; readonly busyMs?: number; readonly machine?: string } = {}) =>
    leases.take({ machine: more.machine ?? "rog", serial: more.serial, busyMs: more.busyMs ?? 0, conversationId });

// A call that may still be waiting: `answer` is undefined until it settles.
const asking = (conversationId: string, more: { readonly serial?: string } = {}) => {
    const call: { settled: boolean; answer: PhoneBusy | undefined } = { settled: false, answer: undefined };
    void take(conversationId, more).then((answer) => {
        call.settled = true;
        call.answer = answer;
    });
    return call;
};

beforeEach(() => {
    clock = 1_000 * MINUTE;
    timers = [];
    leases = createPhoneLeases({
        now: () => clock,
        timer: (ms, run) => {
            const timer = { at: clock + ms, run };
            timers.push(timer);
            return () => void (timers = timers.filter((each) => each !== timer));
        },
    });
});

test("the first to use a phone has it, and its own next calls go through", async () => {
    expect(await take("one")).toBeUndefined();
    await pass(MINUTE);
    expect(await take("one")).toBeUndefined();
});

test("another conversation's call waits, and is told who has the phone and until when", async () => {
    await take("one");
    await pass(MINUTE);
    const second = asking("two");
    await pass(WAIT_MS / 2);
    expect(second.settled).toBe(false);
    // The holder used it once more meanwhile, so its quiet is counted from there.
    await take("one");
    const used = clock;
    await pass(WAIT_MS / 2);
    expect(second).toEqual({
        settled: true,
        answer: { by: "one", since: 1_000 * MINUTE, until: used + IDLE_MS, ahead: 0, placeUntil: clock + PLACE_MS },
    });
});

test("a turn's end hands the phone to whoever is first in line, at once", async () => {
    await take("one");
    const second = asking("two");
    await settle();
    const third = asking("three");
    await settle();
    leases.release("one");
    await settle();
    expect([second.settled, second.answer, third.settled]).toEqual([true, undefined, false]);
    leases.release("two");
    await settle();
    expect([third.settled, third.answer]).toEqual([true, undefined]);
});

test("a phone nobody has used for a while is free, but never in the middle of a long call", async () => {
    await take("one", { busyMs: 10 * MINUTE });
    await pass(9 * MINUTE);
    const second = asking("two");
    await pass(WAIT_MS);
    expect(second.answer).toMatchObject({ by: "one", until: 1_010 * MINUTE + IDLE_MS });
    // Ten minutes for the call, three of quiet.
    await pass(3 * MINUTE);
    expect(await take("two")).toBeUndefined();
});

test("a place in line is kept between two calls, and lapses when nobody comes back for it", async () => {
    await take("one");
    const second = asking("two");
    await pass(WAIT_MS);
    expect(second.answer?.by).toBe("one");
    leases.release("one");
    // Two's place outlasts its call: three has to wait behind it.
    const third = asking("three");
    await pass(MINUTE);
    expect(third.settled).toBe(false);
    expect(await take("two")).toBeUndefined();
    leases.release("two");
    await settle();
    expect(third).toEqual({ settled: true, answer: undefined });

    const fourth = asking("four");
    await pass(WAIT_MS);
    expect(fourth.answer?.by).toBe("three");
    leases.release("three");
    const fifth = asking("five");
    await pass(PLACE_MS);
    expect(fifth).toEqual({ settled: true, answer: undefined });
});

test("a phone others wait for is kept a quarter of an hour at most", async () => {
    for (let minute = 0; minute < SHARED_MS / MINUTE - 1; minute += 1) {
        await take("one");
        await pass(MINUTE);
    }
    const second = asking("two");
    await pass(30_000);
    expect(await take("one")).toBeUndefined();
    expect(second.settled).toBe(false);
    await pass(30_000);
    // Handed over by the clock alone, with the holder's last call half a minute old.
    expect(second).toEqual({ settled: true, answer: undefined });
    const first = asking("one");
    await pass(MINUTE);
    expect(first.settled).toBe(false);
});

test("with nobody waiting, a phone is kept as long as it is used", async () => {
    for (let minute = 0; minute < 60; minute++) {
        expect(await take("one")).toBeUndefined();
        await pass(MINUTE);
    }
});

test("two phones are two leases, and a call that names neither is about whichever is lent", async () => {
    expect(await take("one", { serial: "R5CY" })).toBeUndefined();
    expect(await take("two", { serial: "emulator-5554" })).toBeUndefined();
    expect(await take("three", { machine: "omen" })).toBeUndefined();
    const unnamed = asking("three");
    await settle();
    expect(unnamed.settled).toBe(false);
    leases.release("one");
    await settle();
    expect(unnamed.settled).toBe(false);
    leases.release("two");
    await settle();
    expect(unnamed).toEqual({ settled: true, answer: undefined });
});

test("a turn that ends while its call waits leaves the line, and is lent nothing", async () => {
    await take("one");
    const second = asking("two");
    await settle();
    leases.release("two");
    await settle();
    expect(second).toMatchObject({ settled: true, answer: { by: "two" } });
    leases.release("one");
    expect(await take("three")).toBeUndefined();
});
