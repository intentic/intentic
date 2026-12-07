import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { LOCAL_SILENCE_MS } from "../../agent/run/decide/turn-timeouts.js";
import {
    beforeDeadline,
    DEFAULT_TURN_TIMEOUTS,
    EXPIRED,
    expiredFrame,
    idleWait,
    SETTLED,
    turnLimitsOf,
    turnTimeoutsFor,
    type TurnWatchdog,
    turnWatchdog,
    watchedPull,
    whenDue,
    withTurnCap,
} from "./turn-watchdog.js";

// The clock's arithmetic at its edges, with the system time held still, and the waits it drives under fake timers.

const START = 1_700_000_000_000;

afterEach(() => {
    jest.useRealTimers();
    jest.setSystemTime();
});

test("a turn gets two minutes of silence and half an hour in all", () => {
    expect(DEFAULT_TURN_TIMEOUTS).toEqual({ inactivityMs: 120_000, maxTurnMs: 1_800_000 });
});

test("silence runs out at the inactivity window, and activity restarts the window", () => {
    jest.setSystemTime(START);
    const clock = turnWatchdog({ inactivityMs: 100, maxTurnMs: 1_000 });
    expect(clock.remaining()).toBe(100);

    jest.setSystemTime(START + 60);
    expect(clock.remaining()).toBe(40);
    clock.touch();
    expect(clock.remaining()).toBe(100);

    jest.setSystemTime(START + 160);
    expect(clock.remaining()).toBe(0);
});

test("the hard cap wins over activity: a turn that keeps talking still ends", () => {
    jest.setSystemTime(START);
    const clock = turnWatchdog({ inactivityMs: 100, maxTurnMs: 150 });

    jest.setSystemTime(START + 120);
    clock.touch();
    expect(clock.remaining()).toBe(30);
});

test("an announced wait moves silence past it, and never pulls the deadline in", () => {
    jest.setSystemTime(START);
    const clock = turnWatchdog({ inactivityMs: 100, maxTurnMs: 10_000 });

    clock.extendPast(START + 500);
    expect(clock.remaining()).toBe(600);

    clock.extendPast(START - 50);
    expect(clock.remaining()).toBe(600);
});

test("a caller's own deadline caps the wait when it comes first, and only then", () => {
    jest.setSystemTime(START);
    const clock = turnWatchdog({ inactivityMs: 100, maxTurnMs: 10_000 });

    expect(clock.remaining(START + 30)).toBe(30);
    expect(clock.remaining(START + 5_000)).toBe(100);
});

test("an expiry names the deadline that passed, so a timed-out turn says whether it went silent or ran out of time", () => {
    jest.setSystemTime(START);
    const silent = turnWatchdog({ inactivityMs: 120_000, maxTurnMs: 1_800_000 });
    jest.setSystemTime(START + 30_000);
    silent.touch();
    jest.setSystemTime(START + 155_000);
    expect(silent.expiry()).toBe("nothing arrived for 2m 5s, past the 2m 0s silence limit, 2m 35s into the turn");

    jest.setSystemTime(START);
    const long = turnWatchdog({ inactivityMs: 120_000, maxTurnMs: 1_800_000 });
    jest.setSystemTime(START + 1_795_000);
    long.touch();
    jest.setSystemTime(START + 1_800_000);
    expect(long.expiry()).toBe("the turn reached its 30m 0s cap while still active (the last event came 5s ago)");

    // A turn that had also gone quiet before its cap says so in its own words, not as a still-active one.
    jest.setSystemTime(START);
    const quiet = turnWatchdog({ inactivityMs: 120_000, maxTurnMs: 1_800_000 });
    jest.setSystemTime(START + 1_710_000);
    quiet.touch();
    jest.setSystemTime(START + 1_800_000);
    // 2026-10-17: "cap after 1m 47s with nothing from the loop" read as a turn that died at 1m 47s.
    expect(quiet.expiry()).toBe("the turn reached its 30m 0s cap, 30m 0s in, the loop having sent nothing for the last 1m 30s");

    jest.setSystemTime(START);
    const aborted = turnWatchdog({ inactivityMs: 120_000, maxTurnMs: 1_800_000 });
    jest.setSystemTime(START + 45_000);
    expect(aborted.expiry()).toBe("the loop's own deadline passed 45s into the turn (the last event came 45s ago)");
});

test("an idle wait ends on a wake and on nothing else: it sets no timer of its own", async () => {
    jest.useFakeTimers();
    const wait = idleWait();

    let woke = false;
    const parked = wait.park().then(() => {
        woke = true;
    });
    await advanceTimersByTimeAsync(3_600_000);
    expect(woke).toBe(false);
    expect(jest.getTimerCount()).toBe(0);
    wait.wake();
    await parked;
    expect(woke).toBe(true);
});

test("a wake with nothing parked is dropped rather than ending the next wait early", async () => {
    jest.useFakeTimers();
    const wait = idleWait();
    wait.wake();

    let ended = false;
    const parked = wait.park().then(() => {
        ended = true;
    });
    await advanceTimersByTimeAsync(10);
    expect(ended).toBe(false);
    wait.wake();
    await parked;
    expect(ended).toBe(true);
});

test("a pull drains what is queued before it reports the source settled, each item restarting the silence", async () => {
    jest.setSystemTime(START);
    const queue = ["a", "b"];
    const clock = turnWatchdog({ inactivityMs: 100, maxTurnMs: 10_000 });
    const pull = watchedPull({ take: () => queue.shift(), settled: () => true, clock, wait: idleWait() });

    jest.setSystemTime(START + 90);
    expect(await pull()).toBe("a");
    expect(clock.remaining()).toBe(100);
    expect(await pull()).toBe("b");
    expect(await pull()).toBe(SETTLED);
});

test("a pull parks until a producer wakes it with something to take", async () => {
    jest.useFakeTimers();
    const queue: string[] = [];
    const wait = idleWait();
    const pull = watchedPull({
        take: () => queue.shift(),
        settled: () => false,
        clock: turnWatchdog({ inactivityMs: 1_000, maxTurnMs: 10_000 }),
        wait,
    });

    const pulled = pull();
    await advanceTimersByTimeAsync(10);
    queue.push("late");
    wait.wake();
    expect(await pulled).toBe("late");
});

test("a pull with nothing arriving expires at the inactivity window, not before", async () => {
    jest.useFakeTimers();
    const pull = watchedPull({
        take: (): string | undefined => undefined,
        settled: () => false,
        clock: turnWatchdog({ inactivityMs: 100, maxTurnMs: 10_000 }),
        wait: idleWait(),
    });

    let answer: unknown = "pending";
    const pulled = pull().then((value) => {
        answer = value;
    });
    await advanceTimersByTimeAsync(99);
    expect(answer).toBe("pending");
    await advanceTimersByTimeAsync(1);
    await pulled;
    expect(answer).toBe(EXPIRED);
});

test("a pull's own deadline expires it ahead of the turn's, at that instant", async () => {
    jest.useFakeTimers();
    const graceEnds = Date.now() + 20;
    const pull = watchedPull({
        take: (): string | undefined => undefined,
        settled: () => false,
        clock: turnWatchdog({ inactivityMs: 1_000, maxTurnMs: 10_000 }),
        wait: idleWait(),
        until: () => graceEnds,
    });

    let answer: unknown = "pending";
    const pulled = pull().then((value) => {
        answer = value;
    });
    await advanceTimersByTimeAsync(19);
    expect(answer).toBe("pending");
    await advanceTimersByTimeAsync(1);
    await pulled;
    expect(answer).toBe(EXPIRED);
});

// Pi re-reads its abort grace on every pass, so the grace only shortens each park; expiry still waits for the window.
test("a deadline recomputed on every pass narrows each park without expiring the pull", async () => {
    jest.useFakeTimers();
    const pull = watchedPull({
        take: (): string | undefined => undefined,
        settled: () => false,
        clock: turnWatchdog({ inactivityMs: 100, maxTurnMs: 10_000 }),
        wait: idleWait(),
        until: () => Date.now() + 20,
    });

    let answer: unknown = "pending";
    const pulled = pull().then((value) => {
        answer = value;
    });
    await advanceTimersByTimeAsync(99);
    expect(answer).toBe("pending");
    await advanceTimersByTimeAsync(1);
    await pulled;
    expect(answer).toBe(EXPIRED);
});

test("a stream read that lands in time is its own answer; one that doesn't is EXPIRED", async () => {
    jest.useFakeTimers();
    const clock = turnWatchdog({ inactivityMs: 50, maxTurnMs: 10_000 });

    expect(await beforeDeadline(Promise.resolve("event"), clock)).toBe("event");

    const never = new Promise<string>(() => {});
    const raced = beforeDeadline(never, clock);
    await advanceTimersByTimeAsync(50);
    expect(await raced).toBe(EXPIRED);
});

test("a held clock runs neither deadline, and its release restarts the silence and moves the cap out by the time held", () => {
    jest.setSystemTime(START);
    const clock = turnWatchdog({ inactivityMs: 100, maxTurnMs: 1_000 });

    jest.setSystemTime(START + 50);
    const release = clock.hold();
    // An hour on a card is past both deadlines, and neither has passed.
    jest.setSystemTime(START + 3_600_050);
    expect(clock.remaining()).toBe(Number.POSITIVE_INFINITY);

    release();
    expect(clock.remaining()).toBe(100);
    // The cap is what it was when the hold began, 950ms of turn left, however long the answer took.
    jest.setSystemTime(START + 3_600_050 + 900);
    clock.touch();
    expect(clock.remaining()).toBe(50);
});

test("holds nest: the clock runs again only once the last one is released, and a release counts once", () => {
    jest.setSystemTime(START);
    const clock = turnWatchdog({ inactivityMs: 100, maxTurnMs: 10_000 });
    const first = clock.hold();
    const second = clock.hold();

    first();
    first();
    jest.setSystemTime(START + 500);
    expect(clock.remaining()).toBe(Number.POSITIVE_INFINITY);

    second();
    expect(clock.remaining()).toBe(100);
});

test("a caller's own deadline still runs while the clock is held", () => {
    jest.setSystemTime(START);
    const clock = turnWatchdog({ inactivityMs: 100, maxTurnMs: 10_000 });
    clock.hold();

    expect(clock.remaining(START + 30)).toBe(30);
});

test("a read held on a person outlasts the silence window, which runs again in full from the answer", async () => {
    jest.useFakeTimers();
    const clock = turnWatchdog({ inactivityMs: 5_000, maxTurnMs: 600_000 });
    const answers: (string | typeof EXPIRED)[] = [];
    void beforeDeadline(new Promise<string>(() => {}), clock).then((value) => {
        answers.push(value);
    });

    // Taken while the read is already waiting, as a permission ask lands mid-stream.
    await advanceTimersByTimeAsync(20);
    const release = clock.hold();
    await advanceTimersByTimeAsync(60_000);
    expect(answers).toEqual([]);
    // The timer set before the hold fired once at its deadline, found the clock held, and set none after it.
    expect(jest.getTimerCount()).toBe(0);

    release();
    await advanceTimersByTimeAsync(4_999);
    expect(answers).toEqual([]);
    await advanceTimersByTimeAsync(1);
    expect(answers).toEqual([EXPIRED]);
});

test("a pull on a held clock parks without expiring, and expires a whole window after the release", async () => {
    jest.useFakeTimers();
    const clock = turnWatchdog({ inactivityMs: 5_000, maxTurnMs: 600_000 });
    const release = clock.hold();
    const pull = watchedPull({ take: (): string | undefined => undefined, settled: () => false, clock, wait: idleWait() });

    const answers: (string | typeof EXPIRED | typeof SETTLED)[] = [];
    const pulled = pull().then((value) => {
        answers.push(value);
    });
    await advanceTimersByTimeAsync(30_000);
    expect(answers).toEqual([]);
    expect(jest.getTimerCount()).toBe(0);

    release();
    await advanceTimersByTimeAsync(4_999);
    expect(answers).toEqual([]);
    await advanceTimersByTimeAsync(1);
    await pulled;
    expect(answers).toEqual([EXPIRED]);
});

// 2026-12-07: a held clock's waits looked again every second for as long as a card stayed open. The release is what
// wakes them now, so a window shorter than that second is still kept to the millisecond.
const heldWaits = {
    "a pull": (clock: TurnWatchdog) => watchedPull({ take: (): string | undefined => undefined, settled: () => false, clock, wait: idleWait() })(),
    "a stream read": (clock: TurnWatchdog) => beforeDeadline(new Promise<string>(() => {}), clock),
};

test.each(Object.entries(heldWaits))("%s on a card open for hours sets no timer, and meets a window shorter than a second from the answer", async (_, wait) => {
    jest.useFakeTimers();
    const clock = turnWatchdog({ inactivityMs: 100, maxTurnMs: 600_000 });
    const release = clock.hold();
    const answers: (string | typeof EXPIRED | typeof SETTLED)[] = [];
    const waited = wait(clock).then((value) => {
        answers.push(value);
    });

    await advanceTimersByTimeAsync(3 * 3_600_000);
    expect(jest.getTimerCount()).toBe(0);

    release();
    await advanceTimersByTimeAsync(99);
    expect(answers).toEqual([]);
    await advanceTimersByTimeAsync(1);
    await waited;
    expect(answers).toEqual([EXPIRED]);
});

// An ACP stop's grace while a card is open: the grace is the wait's own deadline, and the hold does not suspend it.
test("a pull's own deadline still ends its wait while the clock is held", async () => {
    jest.useFakeTimers();
    const clock = turnWatchdog({ inactivityMs: 100, maxTurnMs: 10_000 });
    clock.hold();
    const graceEnds = Date.now() + 20;
    const answers: (string | typeof EXPIRED | typeof SETTLED)[] = [];
    const pulled = watchedPull({ take: (): string | undefined => undefined, settled: () => false, clock, wait: idleWait(), until: () => graceEnds })().then(
        (value) => {
            answers.push(value);
        },
    );

    await advanceTimersByTimeAsync(19);
    expect(answers).toEqual([]);
    await advanceTimersByTimeAsync(1);
    await pulled;
    expect(answers).toEqual([EXPIRED]);
});

// A foreground shell's announced wait pushed the window out; the activity after it ends pulls it back in, and a wait
// armed on the far deadline is told rather than sleeping past the near one.
test("a touch pulling in a window an announced wait pushed out wakes the wait at the nearer deadline", async () => {
    jest.useFakeTimers();
    const clock = turnWatchdog({ inactivityMs: 100, maxTurnMs: 600_000 });
    clock.extendPast(Date.now() + 10_000);
    const answers: (string | typeof EXPIRED)[] = [];
    void beforeDeadline(new Promise<string>(() => {}), clock).then((value) => {
        answers.push(value);
    });

    await advanceTimersByTimeAsync(50);
    clock.touch();
    await advanceTimersByTimeAsync(99);
    expect(answers).toEqual([]);
    await advanceTimersByTimeAsync(1);
    expect(answers).toEqual([EXPIRED]);
});

test("the clock tells its listeners when the deadline comes back or moves sooner, and only then", () => {
    jest.setSystemTime(START);
    const clock = turnWatchdog({ inactivityMs: 100, maxTurnMs: 10_000 });
    let told = 0;
    const unsubscribe = clock.onSooner(() => {
        told += 1;
    });

    // Moves that put the deadline later, or suspend it, tell nobody: a wait finds them when its timer fires.
    jest.setSystemTime(START + 10);
    clock.touch();
    clock.extendPast(START + 5_000);
    const first = clock.hold();
    const second = clock.hold();
    first();
    expect(told).toBe(0);

    // The last release brings the deadline back.
    second();
    expect(told).toBe(1);

    // A touch after the announced wait pulls the window back in.
    jest.setSystemTime(START + 20);
    clock.touch();
    expect(told).toBe(2);

    unsubscribe();
    clock.hold()();
    expect(told).toBe(2);
});

test("a wait past the longest timer is set to that timer, not to one that fires at once", () => {
    jest.useFakeTimers();
    const set = jest.spyOn(globalThis, "setTimeout");
    try {
        whenDue({ remaining: () => 40 * 24 * 3_600_000, onSooner: () => () => {} }, () => {})();
        expect(set.mock.calls.map(([, ms]) => ms)).toEqual([2_147_483_647]);
    } finally {
        set.mockRestore();
    }
});

// What a vendor's announced wait has to fit inside: the cap alone, however far the silence window was moved.
test("the cap's own remainder ignores the silence window, and a held clock has none to run out", () => {
    jest.setSystemTime(START);
    const clock = turnWatchdog({ inactivityMs: 100, maxTurnMs: 1_000 });
    clock.extendPast(START + 5_000);

    jest.setSystemTime(START + 400);
    expect(clock.capRemaining()).toBe(600);

    const release = clock.hold();
    expect(clock.capRemaining()).toBe(Number.POSITIVE_INFINITY);
    jest.setSystemTime(START + 900);
    release();
    // The time held moved the cap out by as much.
    expect(clock.capRemaining()).toBe(600);
});

// The owner's own cap (SandboxSettings.turnCapMinutes) replaces the loop's default; nothing set keeps it.
test("a turn's own cap replaces the loop's default, and none keeps it", () => {
    expect(withTurnCap(DEFAULT_TURN_TIMEOUTS, 90 * 60_000)).toEqual({ ...DEFAULT_TURN_TIMEOUTS, maxTurnMs: 90 * 60_000 });
    expect(withTurnCap(DEFAULT_TURN_TIMEOUTS, undefined)).toBe(DEFAULT_TURN_TIMEOUTS);
});

// Every loop ends an expired turn the same way: silence is an outage the daemon re-runs, the cap is the turn's own ceiling.
test("an expired turn is coded the same for every loop: silence as an outage, the cap as the turn's ceiling", () => {
    jest.useFakeTimers();
    jest.setSystemTime(START);
    const quiet = turnWatchdog({ inactivityMs: 1_000, maxTurnMs: 60_000 });
    jest.setSystemTime(START + 2_000);
    expect(expiredFrame(quiet, (why) => `X timed out: ${why}.`)).toEqual({
        kind: "error",
        code: "provider-outage",
        message: "X timed out: nothing arrived for 2s, past the 1s silence limit, 2s into the turn.",
        own: true,
    });
    const capped = turnWatchdog({ inactivityMs: 120_000, maxTurnMs: 1_000 });
    jest.setSystemTime(START + 4_000);
    expect(expiredFrame(capped, (why) => why)).toMatchObject({ code: "turn-cap", message: expect.stringContaining("cap") });
});

test("a turn on local timeouts gets the local silence window and its own cap; any other keeps the loop's", () => {
    expect(turnTimeoutsFor(DEFAULT_TURN_TIMEOUTS, { turnCapMs: 3_600_000, timeouts: "local" })).toEqual({
        inactivityMs: LOCAL_SILENCE_MS,
        maxTurnMs: 3_600_000,
        local: true,
    });
    expect(turnTimeoutsFor(DEFAULT_TURN_TIMEOUTS, { turnCapMs: 3_600_000 })).toEqual({ inactivityMs: 120_000, maxTurnMs: 3_600_000 });
    // A loop that already waits longer keeps its window.
    expect(turnTimeoutsFor({ inactivityMs: LOCAL_SILENCE_MS * 2, maxTurnMs: 1_000 }, { timeouts: "local" }).inactivityMs).toBe(LOCAL_SILENCE_MS * 2);
    // A loop carrying the limits on its own turn object carries only what the spec sets.
    expect(turnLimitsOf({ turnCapMs: undefined, timeouts: undefined })).toBeUndefined();
    expect(turnLimitsOf({ turnCapMs: undefined, timeouts: "local" })).toEqual({ timeouts: "local" });
});

test("a model server on the owner's hardware silent for minutes is still waited for, and silence past its window is no outage", () => {
    jest.setSystemTime(START);
    const clock = turnWatchdog(turnTimeoutsFor(DEFAULT_TURN_TIMEOUTS, { turnCapMs: 3_600_000, timeouts: "local" }));
    // Ten minutes reading a prompt: on a cloud API's window this turn had ended eight minutes ago.
    jest.setSystemTime(START + 10 * 60_000);
    expect(clock.remaining()).toBeGreaterThan(0);

    jest.setSystemTime(START + LOCAL_SILENCE_MS + 1_000);
    expect(clock.remaining()).toBeLessThanOrEqual(0);
    const frame = expiredFrame(clock, (why) => `X timed out: ${why}.`);
    expect(frame.code).toBeUndefined();
    expect(frame).toMatchObject({
        kind: "error",
        own: true,
        message: expect.stringContaining("a model server on your own hardware is given to answer"),
    });
});

test("the cap still ends a turn on local timeouts, coded as the cap", () => {
    jest.setSystemTime(START);
    const clock = turnWatchdog(turnTimeoutsFor(DEFAULT_TURN_TIMEOUTS, { turnCapMs: 60_000, timeouts: "local" }));
    jest.setSystemTime(START + 61_000);
    expect(expiredFrame(clock, (why) => why)).toMatchObject({ code: "turn-cap" });
});
