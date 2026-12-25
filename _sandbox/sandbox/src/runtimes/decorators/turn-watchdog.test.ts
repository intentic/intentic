import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { CAP_WHILE_ACTIVE } from "../../agent/run/frames/cap-words.js";
import { LOCAL_SILENCE_MS } from "../../agent/run/decide/turn-timeouts.js";
import { noteTurnWait, turnWaitsSince } from "../../seams/turn-time/turn-waits.js";
import { DEFAULT_TURN_TIMEOUTS, EXPIRED, expiredFrame, idleWait, SETTLED, type TurnTimeouts, turnLimitsOf, turnTimeoutsFor, turnWatchdog, watchedPull, whenDue } from "./turn-watchdog.js";

// The clock's arithmetic at its edges, and the waits it drives, all under held time.

const START = 1_700_000_000_000;
const HELD = Number.POSITIVE_INFINITY;

beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(START);
});
afterEach(() => {
    jest.useRealTimers();
    jest.setSystemTime();
});

const at = (ms: number): void => {
    jest.setSystemTime(START + ms);
};

test("activity restarts the silence window, an announced wait only ever pushes it out, and a caller's deadline caps the wait", () => {
    const clock = turnWatchdog({ inactivityMs: 100, maxTurnMs: 10_000 });
    at(60);
    expect(clock.remaining()).toBe(40);
    clock.touch();
    expect(clock.remaining()).toBe(100);
    expect(clock.remaining(START + 90)).toBe(30);
    expect(clock.remaining(START + 5_000)).toBe(100);
    clock.extendPast(START + 500);
    expect(clock.remaining()).toBe(540);
    clock.extendPast(START - 50);
    expect(clock.remaining()).toBe(540);
});

test("the hard cap wins over activity and ignores the silence window", () => {
    const clock = turnWatchdog({ inactivityMs: 100, maxTurnMs: 150 });
    at(120);
    clock.touch();
    expect(clock.remaining()).toBe(30);
    clock.extendPast(START + 5_000);
    expect(clock.capRemaining()).toBe(30);
});

// (2026-12-25) galaxy-32ud ended at its 30-minute cap three times running, 13 to 14 of them spent waiting for memory.
test("what the memory gate held the turn's commands is no part of its cap, counted once however it overlaps", () => {
    const clock = turnWatchdog(turnTimeoutsFor({ inactivityMs: 100, maxTurnMs: 1_000 }, { conversationId: "galaxy" }));
    const other = turnWatchdog(turnTimeoutsFor({ inactivityMs: 100, maxTurnMs: 1_000 }, { conversationId: "comb" }));
    // Two commands waiting beside each other over 100..400 and 200..500, then one of which only 100 ms fall outside a hold.
    noteTurnWait("galaxy", "memory", 300, START + 400);
    noteTurnWait("galaxy", "memory", 300, START + 500);
    // Not the gate's: a hook's time is the turn's own.
    noteTurnWait("galaxy", "callHooks", 300, START + 500);
    at(600);
    const release = clock.hold();
    at(800);
    release();
    noteTurnWait("galaxy", "memory", 300, START + 800);
    expect([clock.capRemaining(), other.capRemaining()]).toEqual([900, 200]);
    // One from before the turn is no part of it.
    noteTurnWait("comb", "memory", 500, START + 100);
    expect(other.capRemaining()).toBe(300);
    turnWaitsSince("galaxy", HELD);
    turnWaitsSince("comb", HELD);
});

test("a held clock runs neither deadline until its last hold is released, once each; the silence restarts and the cap moves out by the time held", () => {
    const clock = turnWatchdog({ inactivityMs: 100, maxTurnMs: 1_000 });
    at(50);
    const first = clock.hold();
    const second = clock.hold();
    first();
    first();
    // An hour on a card is past both deadlines, and neither has passed; a caller's own still runs.
    at(3_600_050);
    expect([clock.remaining(), clock.capRemaining()]).toEqual([HELD, HELD]);
    expect(clock.remaining(START + 3_600_080)).toBe(30);
    second();
    expect([clock.remaining(), clock.capRemaining()]).toEqual([100, 950]);
});

// What the pull had answered a millisecond before `ms`, and at it.
const around = async (pulled: Promise<unknown>, ms: number): Promise<unknown[]> => {
    let answer: unknown = "pending";
    void pulled.then((value) => {
        answer = value;
    });
    await advanceTimersByTimeAsync(ms - 1);
    const before = answer;
    await advanceTimersByTimeAsync(1);
    return [before, answer];
};
const EXPIRES = ["pending", EXPIRED];
const TIMES: TurnTimeouts = { inactivityMs: 100, maxTurnMs: 600_000 };
const quietPull = (clock = turnWatchdog(TIMES), until?: () => number) =>
    watchedPull({ take: (): string | undefined => undefined, settled: () => false, clock, wait: idleWait(), ...(until === undefined ? {} : { until }) })();

test("a pull drains what is queued before it reports the source settled, each item restarting the silence", async () => {
    const queue = ["a", "b"];
    const clock = turnWatchdog(TIMES);
    const pull = watchedPull({ take: () => queue.shift(), settled: () => true, clock, wait: idleWait() });
    at(90);
    expect(await pull()).toBe("a");
    expect(clock.remaining()).toBe(100);
    expect([await pull(), await pull()]).toEqual(["b", SETTLED]);
});

test("a pull parks until a producer wakes it; a wake with nothing parked does not end the next wait early", async () => {
    const queue: string[] = [];
    const wait = idleWait();
    wait.wake();
    const pulled = watchedPull({ take: () => queue.shift(), settled: () => false, clock: turnWatchdog(TIMES), wait })();
    await advanceTimersByTimeAsync(10);
    queue.push("late");
    wait.wake();
    expect(await pulled).toBe("late");
});

test("a pull expires at the silence window, or at its own deadline when that comes first, held clock or not", async () => {
    expect(await around(quietPull(), 100)).toEqual(EXPIRES);
    // Pi re-reads its abort grace on every pass, so the grace only shortens each park.
    expect(await around(quietPull(undefined, () => Date.now() + 20), 100)).toEqual(EXPIRES);
    // An ACP stop's grace while a card is open: the hold does not suspend it.
    const held = turnWatchdog(TIMES);
    held.hold();
    const graceEnds = Date.now() + 20;
    expect(await around(quietPull(held, () => graceEnds), 20)).toEqual(EXPIRES);
});

// 2026-12-07: a held clock's waits looked again every second for as long as a card stayed open.
test("a pull on a card open for hours sets no timer, and expires a whole window after the answer", async () => {
    const clock = turnWatchdog(TIMES);
    const pulled = quietPull(clock);
    await advanceTimersByTimeAsync(20);
    // Taken while the pull is already waiting, as a permission ask lands mid-stream.
    const release = clock.hold();
    await advanceTimersByTimeAsync(3 * 3_600_000);
    expect(jest.getTimerCount()).toBe(0);
    release();
    expect(await around(pulled, 100)).toEqual(EXPIRES);
});

// A foreground shell's announced wait pushed the window out; the activity after it ends pulls it back in.
test("a touch pulling in a window an announced wait pushed out wakes the wait at the nearer deadline", async () => {
    const clock = turnWatchdog(TIMES);
    clock.extendPast(Date.now() + 10_000);
    const pulled = quietPull(clock);
    await advanceTimersByTimeAsync(50);
    clock.touch();
    expect(await around(pulled, 100)).toEqual(EXPIRES);
});

test("a wait past the longest timer is set to that timer, not to one that fires at once", () => {
    const set = jest.spyOn(globalThis, "setTimeout");
    try {
        whenDue({ remaining: () => 40 * 24 * 3_600_000, onSooner: () => () => {} }, () => {})();
        expect(set.mock.calls.map(([, ms]) => ms)).toEqual([2_147_483_647]);
    } finally {
        set.mockRestore();
    }
});

test("a turn's own cap replaces the loop's default, and local timeouts widen the silence window without ever narrowing it", () => {
    expect(turnTimeoutsFor(DEFAULT_TURN_TIMEOUTS, {})).toEqual(DEFAULT_TURN_TIMEOUTS);
    expect(turnTimeoutsFor(DEFAULT_TURN_TIMEOUTS, { turnCapMs: 3_600_000 })).toEqual({ ...DEFAULT_TURN_TIMEOUTS, maxTurnMs: 3_600_000 });
    expect(turnTimeoutsFor(DEFAULT_TURN_TIMEOUTS, { turnCapMs: 3_600_000, timeouts: "local" })).toEqual({ inactivityMs: LOCAL_SILENCE_MS, maxTurnMs: 3_600_000, local: true });
    expect(turnTimeoutsFor({ inactivityMs: LOCAL_SILENCE_MS * 2, maxTurnMs: 1_000 }, { timeouts: "local" }).inactivityMs).toBe(LOCAL_SILENCE_MS * 2);
    expect(turnLimitsOf({ turnCapMs: undefined, timeouts: undefined })).toBeUndefined();
});

// Every loop ends an expired turn the same way: silence is an outage the daemon re-runs, except on the owner's own
// hardware, where it is more often a model still reading its prompt; the cap is the turn's own ceiling. The daemon
// carries on a turn that was still working at its cap by the sentence alone.
test.each<[string, TurnTimeouts, number, string | undefined, boolean]>([
    ["silence", { inactivityMs: 120_000, maxTurnMs: 1_800_000 }, 125_000, "provider-outage", false],
    ["silence on local timeouts", { inactivityMs: 120_000, maxTurnMs: 1_800_000, local: true }, 125_000, undefined, false],
    ["the cap, still working", { inactivityMs: 120_000, maxTurnMs: 200_000 }, 5_000, "turn-cap", true],
    ["the cap on local timeouts", { inactivityMs: 120_000, maxTurnMs: 200_000, local: true }, 5_000, "turn-cap", true],
    ["the cap, gone quiet", { inactivityMs: 120_000, maxTurnMs: 190_000 }, 90_000, "turn-cap", false],
])("an expired turn is coded the same for every loop: %s", (_what, timeouts, quietMs, code, stillActive) => {
    const clock = turnWatchdog(timeouts);
    at(timeouts.maxTurnMs === 200_000 ? 195_000 : 100_000);
    clock.touch();
    jest.advanceTimersByTime(quietMs);
    const frame = expiredFrame(clock, (why) => `X timed out: ${why}.`);
    expect(frame).toMatchObject({ kind: "error", own: true });
    expect(frame.code).toBe(code as typeof frame.code);
    expect(frame.message.includes(CAP_WHILE_ACTIVE)).toBe(stillActive);
});
