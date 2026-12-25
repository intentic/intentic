import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { sayMachineWoke } from "../seams/sleep/machine-woke.js";
import { type DueAt, FAILED_RETRY_MS, type NudgedPass, nudgedPass, type NudgedPassOptions, TIMER_CEILING_MS } from "./nudged-pass.js";

// Each case is one started pass over fake timers: `runs` is when it ran, `reports` what the next run says falls due.
let passes: NudgedPass;
let runs: number[];
let reports: (due: DueAt) => void;
let held: Promise<void> | undefined;
const failures: string[] = [];

const started = (options: Omit<NudgedPassOptions, "failed">): void => {
    passes = nudgedPass(
        async (now, due) => {
            runs.push(now);
            reports(due);
            await held;
        },
        { ...options, failed: (error) => void failures.push(error.message) },
    );
    passes.start();
};
// What the next run alone reports, relative to now.
const reportsOnce = (...inMs: number[]): void => {
    const instants = inMs.map((ms) => Date.now() + ms);
    reports = (due) => instants.splice(0).forEach(due);
};
const ranAfter = async (ms: number): Promise<number> => {
    await advanceTimersByTimeAsync(ms);
    return runs.length;
};

beforeEach(() => {
    jest.useFakeTimers();
    runs = [];
    reports = () => undefined;
    held = undefined;
    failures.length = 0;
});
afterEach(() => {
    passes.stop();
    jest.useRealTimers();
});

test("nudges run one pass soon, however many came before it ran; one heard while a pass runs is owed a pass after it", async () => {
    started({ backstopMs: 60_000, settleMs: 10 });
    passes.nudge();
    passes.nudge();
    expect([await ranAfter(9), await ranAfter(1), await ranAfter(50)]).toEqual([0, 1, 1]);

    // The pass may have read the state before the event that nudged it.
    const { promise, resolve } = Promise.withResolvers<void>();
    held = promise;
    const running = passes.run();
    passes.nudge();
    passes.nudge();
    resolve();
    await running;
    expect([runs.length, await ranAfter(10), await ranAfter(50)]).toEqual([2, 3, 3]);
});

test("a pass runs again at the soonest instant the last one reported, not at the backstop", async () => {
    started({ backstopMs: 60_000 });
    reportsOnce(400, 150);
    await passes.run();
    expect([await ranAfter(149), await ranAfter(1), await ranAfter(250)]).toEqual([1, 2, 2]);
});

// An instant that stays in the past (a hold the pass judged due but did not fire) must not spin the pass.
test("an instant already past waits the floor, and a stopped pass arms nothing", async () => {
    started({ backstopMs: 60_000, floorMs: 200 });
    reports = (due) => due(0);
    await passes.run();
    expect([await ranAfter(199), await ranAfter(1)]).toEqual([1, 2]);
    passes.stop();
    expect(await ranAfter(300)).toBe(2);
});

// A slow pass can outlast the instant it reported: no pass has seen that one due yet, so the next comes at once rather
// than a floor later (the scheduler's one-time wake fired a second late under CI load, 2026-10-21).
test("an instant that falls due while its pass still runs is run soon after, not a floor later", async () => {
    started({ backstopMs: 60_000, settleMs: 10, floorMs: 5_000 });
    reportsOnce(30);
    const { promise, resolve } = Promise.withResolvers<void>();
    held = promise;
    const first = passes.run();
    await advanceTimersByTimeAsync(80);
    resolve();
    await first;
    expect([await ranAfter(9), await ranAfter(1)]).toEqual([1, 2]);
});

test("a pass not started runs only when asked, with the clock it is given: no nudge, instant or backstop runs it", async () => {
    started({ backstopMs: 20, settleMs: 5 });
    passes.stop();
    reportsOnce(10);
    await passes.run(1_234);
    passes.nudge();
    await advanceTimersByTimeAsync(80);
    expect(runs).toEqual([1_234]);
});

// With no backstop, a pass that threw before it reported anything would otherwise wait for an unrelated event.
test("without a backstop an idle pass arms no timer, and one that throws runs again after the retry delay", async () => {
    started({ settleMs: 10 });
    expect(jest.getTimerCount()).toBe(0);
    reports = () => {
        throw new Error("manifest unreadable");
    };
    passes.nudge();
    expect(await ranAfter(10)).toBe(1);
    expect(failures).toEqual(["manifest unreadable"]);
    reports = () => undefined;
    expect(await ranAfter(FAILED_RETRY_MS)).toBe(2);
    expect(jest.getTimerCount()).toBe(0);
});

// Past setTimeout's ceiling an instant is waited for in stretches; past a backstop that is down, nothing else runs it.
test.each<[string, number, Omit<NudgedPassOptions, "failed">]>([
    ["the timer ceiling", TIMER_CEILING_MS + 1_000, {}],
    ["a backstop that is down", 5_000, { backstopMs: 1_000, backstopWhile: () => false }],
])("an instant past %s is still run at its moment", async (_what, inMs, options) => {
    started(options);
    reportsOnce(inMs);
    await passes.run();
    expect([await ranAfter(inMs - 1), await ranAfter(1)]).toEqual([1, 2]);
});

// The resume pass's backstop is there for a held thing's unannounced move: with nothing held it has nothing to catch.
test("a backstop asked for only while something is held beats only then", async () => {
    let holding = false;
    started({ backstopMs: 1_000, backstopWhile: () => holding, settleMs: 10 });
    expect(await ranAfter(5_000)).toBe(0);
    holding = true;
    passes.nudge();
    expect([await ranAfter(10), await ranAfter(2_000)]).toEqual([1, 3]);
    holding = false;
    expect([await ranAfter(1_000), await ranAfter(5_000), jest.getTimerCount()]).toEqual([4, 4, 0]);
});

// (2026-12-24) The due timer runs on a clock that stands still while the machine sleeps, so on its own a moment that passed
// in the sleep rings a whole sleep late.
test("a machine that woke runs one pass at once, while the pass is started", async () => {
    const woke = async (): Promise<number> => {
        sayMachineWoke({ warn: () => undefined });
        return ranAfter(10);
    };
    started({ settleMs: 10 });
    reports = (due) => due(Date.now() + 3_600_000);
    await passes.run();
    jest.setSystemTime(Date.now() + 8 * 3_600_000);
    expect(await woke()).toBe(2);
    passes.stop();
    expect(await woke()).toBe(2);
});
