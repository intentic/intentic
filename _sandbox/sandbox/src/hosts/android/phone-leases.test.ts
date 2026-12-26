import { createPhoneLeases, IDLE_MS, type PhoneBusy, type PhoneLeases, PLACE_MS, type RemotePhone, type RemotePhones, RETRY_MS, SHARED_MS, WAIT_MS } from "./phone-leases.js";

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

const timer = (ms: number, run: () => void): (() => void) => {
    const due = { at: clock + ms, run };
    timers.push(due);
    return () => void (timers = timers.filter((each) => each !== due));
};

beforeEach(() => {
    clock = 1_000 * MINUTE;
    timers = [];
    leases = createPhoneLeases({ now: () => clock, timer });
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

// BETWEEN SANDBOXES: the computer's daemon lends the phone to one sandbox at a time, and this line stays in front of it.
describe("a phone another sandbox has", () => {
    // What the computer's daemon answers this sandbox, as the test sets it; what it was asked and given back, in order.
    let there: RemotePhone | undefined;
    let said: string[];
    const remote: RemotePhones = {
        take: async (ask) => {
            said.push(`take ${ask.conversationId}`);
            return there;
        },
        release: (phone) => void said.push(`release ${phone.machine}`),
    };

    beforeEach(() => {
        there = { lent: true };
        said = [];
        leases = createPhoneLeases({ now: () => clock, timer, remote });
    });

    test("the conversation whose turn it is here takes it there too, and no answer from there lends it as before", async () => {
        expect(await take("one")).toBeUndefined();
        there = undefined;
        expect(await take("one")).toBeUndefined();
        expect(said).toEqual(["take one", "take one"]);
    });

    test("a call waits in line while another sandbox has it, asking again, and goes once it is this sandbox's", async () => {
        there = { lent: false, heldForMs: MINUTE, freeInMs: 2 * MINUTE, ahead: 0 };
        const waiting = asking("one");
        // Meanwhile another conversation here is behind it: this sandbox does not have the phone for anyone.
        const behind = asking("two");
        await pass(RETRY_MS);
        expect(said.filter((line) => line === "take one").length).toBeGreaterThanOrEqual(2);
        expect(said).not.toContain("take two");
        expect(waiting.settled).toBe(false);
        there = { lent: true };
        await pass(RETRY_MS);
        expect(waiting).toEqual({ settled: true, answer: undefined });
        expect(behind.settled).toBe(false);
    });

    test("one that waited in vain is told a conversation in another sandbox has it, never which", async () => {
        there = { lent: false, heldForMs: 4 * MINUTE, freeInMs: 3 * MINUTE, ahead: 1 };
        const waiting = asking("one");
        await pass(WAIT_MS);
        expect(waiting.settled).toBe(true);
        expect(waiting.answer).toMatchObject({ by: undefined, ahead: 1, placeUntil: clock + PLACE_MS });
        expect(waiting.answer?.since).toBeLessThanOrEqual(clock - 4 * MINUTE + RETRY_MS);
    });

    test("a phone nobody here holds or waits for any more is given back there; one passed on here stays this sandbox's", async () => {
        await take("one");
        const next = asking("two");
        leases.release("one");
        await pass(1);
        expect(next).toEqual({ settled: true, answer: undefined });
        expect(said).not.toContain("release rog");
        leases.release("two");
        expect(said.at(-1)).toBe("release rog");
    });
});
