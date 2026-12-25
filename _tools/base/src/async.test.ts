import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import {
    anySignal,
    Coalescer,
    createBackoff,
    Delayer,
    keyedLock,
    Latest,
    mapPool,
    narrate,
    pollFor,
    pollUntil,
    retry,
    retryAfterMs,
    SingleFlight,
    sleep,
    startPeriodic,
    TimeoutError,
    unlessAborted,
    watchQueue,
    whenAborted,
    withDeadline,
    within,
    withTimeout,
} from "./async.js";

beforeEach(() => {
    jest.useFakeTimers();
});

afterEach(() => {
    jest.useRealTimers();
});

const never = new Promise<never>(() => undefined);

// What a promise came to, caught before the clock moves so a rejection is never unhandled during a tick.
const outcomeOf = <T>(promise: Promise<T>): { readonly settled: () => boolean; readonly value: Promise<unknown> } => {
    let done = false;
    const value = promise
        .catch((error: unknown) => error)
        .finally(() => {
            done = true;
        });
    return { settled: () => done, value };
};

const listenerCount = (signal: AbortSignal): (() => number) => {
    const added = jest.spyOn(signal, `addEventListener`);
    const removed = jest.spyOn(signal, `removeEventListener`);
    return () => added.mock.calls.length - removed.mock.calls.length;
};

describe(`Delayer`, () => {
    it(`runs the last task once the caller goes quiet, and answers every caller of the window`, async () => {
        const delayer = new Delayer<string>(50);
        const first = delayer.trigger(() => `stale`);
        await advanceTimersByTimeAsync(5);
        const task = jest.fn(() => `latest`);
        const second = delayer.trigger(task);
        await advanceTimersByTimeAsync(49);
        expect(task).not.toHaveBeenCalled();
        await advanceTimersByTimeAsync(1);
        expect(await Promise.all([first, second])).toEqual([`latest`, `latest`]);
        expect(task).toHaveBeenCalledTimes(1);
    });

    it(`rejects the window's promise when the task throws`, async () => {
        const run = outcomeOf(
            new Delayer<string>(10).trigger(() => {
                throw new Error(`task failed`);
            }),
        );
        await advanceTimersByTimeAsync(10);
        expect(await run.value).toMatchObject({ message: `task failed` });
    });

    it(`runs at the ceiling however often it is retriggered, then opens a fresh window`, async () => {
        const delayer = new Delayer<number>(50, { maxWaitMs: 120 });
        let runs = 0;
        const task = (): number => ++runs;
        for (let step = 0; step < 4; step += 1) {
            void delayer.trigger(task);
            await advanceTimersByTimeAsync(29);
        }
        await advanceTimersByTimeAsync(3);
        expect(runs).toBe(0);
        await advanceTimersByTimeAsync(1);
        expect(runs).toBe(1);
        expect(delayer.isPending).toBe(false);
        void delayer.trigger(task);
        await advanceTimersByTimeAsync(50);
        expect(runs).toBe(2);
    });

    it(`drops the pending run when disposed, its ceiling included`, async () => {
        const delayer = new Delayer<number>(50, { maxWaitMs: 60 });
        const task = jest.fn(() => 1);
        void delayer.trigger(task);
        delayer.dispose();
        await advanceTimersByTimeAsync(200);
        expect(task).not.toHaveBeenCalled();
        expect(delayer.isPending).toBe(false);
    });
});

describe(`Coalescer`, () => {
    it(`flushes on the window its first item opened, then opens a fresh one`, () => {
        const flushed: (readonly string[])[] = [];
        // Detached, as a watcher's callback is.
        const { add } = new Coalescer<string>(50, (batch) => flushed.push(batch));
        add(`a`);
        jest.advanceTimersByTime(40);
        add(`b`);
        jest.advanceTimersByTime(10);
        add(`c`);
        jest.advanceTimersByTime(50);
        expect(flushed).toEqual([[`a`, `b`], [`c`]]);
    });

    it(`emits what it holds on flushNow, drops it on dispose, and never flushes an empty batch`, () => {
        const flushed: (readonly string[])[] = [];
        const coalescer = new Coalescer<string>(50, (batch) => flushed.push(batch));
        coalescer.flushNow();
        coalescer.add(`held`);
        coalescer.flushNow();
        jest.advanceTimersByTime(100);
        coalescer.add(`dropped`);
        coalescer.dispose();
        jest.advanceTimersByTime(100);
        expect(flushed).toEqual([[`held`]]);
    });
});

describe(`SingleFlight`, () => {
    it(`shares one run per key while it is in flight, and nothing once it settles`, async () => {
        const flight = new SingleFlight<string, number>();
        const { promise, resolve } = Promise.withResolvers<number>();
        const task = jest.fn(() => promise);
        const first = flight.run(`account`, task);
        expect(flight.run(`account`, task)).toBe(first);
        expect(flight.joined(`account`)).toBe(first);
        expect(flight.joined(`other`)).toBeUndefined();
        void flight.run(`other`, task);
        expect(task).toHaveBeenCalledTimes(2);
        resolve(42);
        expect(await first).toBe(42);
        expect(flight.size).toBe(0);
    });

    it(`lets the next caller retry after a failed run`, async () => {
        const flight = new SingleFlight<string, number>();
        await expect(flight.run(`account`, () => Promise.reject(new Error(`transient`)))).rejects.toThrow(`transient`);
        expect(await flight.run(`account`, async () => 7)).toBe(7);
    });

    it(`keeps a run started after a dispose joinable when the run from before it settles`, async () => {
        const flight = new SingleFlight<string, string>();
        const { promise: before, resolve: finishBefore } = Promise.withResolvers<string>();
        void flight.run(`k`, () => before);
        flight.dispose();
        const current = flight.run(`k`, () => never);
        finishBefore(`old`);
        await advanceTimersByTimeAsync(0);
        expect(flight.joined(`k`)).toBe(current);
    });
});

describe(`keyedLock`, () => {
    it(`runs one task at a time per key, the next after the last however it ended`, async () => {
        const lock = keyedLock<string>();
        const order: string[] = [];
        const slow = (name: string, fail = false) =>
            outcomeOf(
                lock(name.slice(0, 1), async () => {
                    order.push(`${name} start`);
                    await sleep(10);
                    order.push(`${name} end`);
                    if (fail) {
                        throw new Error(name);
                    }
                    return name;
                }),
            );
        const runs = [slow(`a1`, true), slow(`a2`), slow(`b1`)];
        await advanceTimersByTimeAsync(20);
        expect(await Promise.all(runs.map((run) => run.value))).toEqual([new Error(`a1`), `a2`, `b1`]);
        // Another key never waits on this one's queue.
        expect(order).toEqual([`a1 start`, `b1 start`, `a1 end`, `b1 end`, `a2 start`, `a2 end`]);
    });
});

describe(`mapPool`, () => {
    it(`never runs more than its limit at once, and settles a failure only after the tasks still running`, async () => {
        const finished: number[] = [];
        let active = 0;
        let most = 0;
        const run = outcomeOf(
            mapPool([10, 20, 30, 40, 50], 2, async (ms) => {
                most = Math.max(most, ++active);
                await sleep(ms);
                active -= 1;
                if (ms === 10) {
                    throw new Error(`first`);
                }
                finished.push(ms);
            }),
        );
        await advanceTimersByTimeAsync(10);
        expect(run.settled()).toBe(false);
        await advanceTimersByTimeAsync(200);
        expect(await run.value).toMatchObject({ message: `first` });
        expect(finished).toEqual([20, 30, 40, 50]);
        expect(most).toBe(2);
    });
});

describe(`sleep`, () => {
    it(`resolves after the delay, or early when its signal aborts, leaving no listener behind`, async () => {
        const controller = new AbortController();
        const listeners = listenerCount(controller.signal);
        const whole = outcomeOf(sleep(100, { signal: controller.signal }));
        const cut = outcomeOf(sleep(10_000, { signal: controller.signal }));
        await advanceTimersByTimeAsync(99);
        expect(whole.settled()).toBe(false);
        await advanceTimersByTimeAsync(1);
        expect([whole.settled(), cut.settled()]).toEqual([true, false]);
        controller.abort();
        await cut.value;
        expect(listeners()).toBe(0);
        await sleep(10_000, { signal: controller.signal });
    });
});

describe(`withTimeout`, () => {
    it(`answers with the promise, or rejects with the message at the deadline and not a tick before`, async () => {
        await expect(withTimeout(Promise.resolve(`ok`), 1_000)).resolves.toBe(`ok`);
        await expect(withTimeout(Promise.reject(new Error(`own`)), 1_000)).rejects.toThrow(`own`);
        expect(jest.getTimerCount()).toBe(0);
        const late = outcomeOf(withTimeout(never, 100, `Timed out reading notes`));
        await advanceTimersByTimeAsync(99);
        expect(late.settled()).toBe(false);
        await advanceTimersByTimeAsync(1);
        expect(await late.value).toMatchObject({ message: `Timed out reading notes` });
    });
});

describe(`within`, () => {
    it(`answers with the work, its failure, or the fallback once the time passes`, async () => {
        await expect(within(() => `now`, 100, `late`)).resolves.toBe(`now`);
        await expect(
            within(
                () => {
                    throw new Error(`broke`);
                },
                100,
                `late`,
            ),
        ).rejects.toThrow(`broke`);
        expect(jest.getTimerCount()).toBe(0);
        const waiting = within(never, 100, `late`, { unref: true });
        await advanceTimersByTimeAsync(100);
        expect(await waiting).toBe(`late`);
    });
});

describe(`unlessAborted`, () => {
    it(`answers with the promise, or the fallback the moment the signal aborts, leaving no listener per read`, async () => {
        const controller = new AbortController();
        const listeners = listenerCount(controller.signal);
        await expect(unlessAborted(Promise.resolve(`ok`), controller.signal, `stopped`)).resolves.toBe(`ok`);
        await expect(unlessAborted(Promise.reject(new Error(`broke`)), controller.signal, 0)).rejects.toThrow(`broke`);
        expect(listeners()).toBe(0);
        const waiting = unlessAborted(never, controller.signal, `stopped`);
        controller.abort();
        expect(await waiting).toBe(`stopped`);
        expect(await unlessAborted(never, controller.signal, `already`)).toBe(`already`);
    });
});

describe(`withDeadline`, () => {
    const rejectsOnAbort = (signal: AbortSignal): Promise<never> =>
        new Promise((_resolve, reject) => {
            signal.addEventListener(`abort`, () => reject(new Error(`the work's own error`)), { once: true });
        });

    it(`stops the work at the deadline with a TimeoutError, whatever the work rejects with when told to stop`, async () => {
        let seen: AbortSignal | undefined;
        const result = outcomeOf(
            withDeadline(
                (signal) => {
                    seen = signal;
                    return rejectsOnAbort(signal);
                },
                100,
                { message: `no answer` },
            ),
        );
        await advanceTimersByTimeAsync(99);
        expect(seen?.aborted).toBe(false);
        await advanceTimersByTimeAsync(1);
        const error = await result.value;
        expect(error).toBeInstanceOf(TimeoutError);
        expect(error).toMatchObject({ message: `no answer` });
        expect(seen?.reason).toBe(error);
    });

    it(`stops with the caller's reason, mid-way for work that ignores its signal and before it for one already stopped`, async () => {
        const caller = new AbortController();
        const running = outcomeOf(withDeadline(() => never, 10_000, { signal: caller.signal }));
        caller.abort(`stopped`);
        expect(await running.value).toBe(`stopped`);
        const throws = (): Promise<never> => {
            throw new Error(`sync throw`);
        };
        expect(await outcomeOf(withDeadline(throws, 1_000, { signal: caller.signal })).value).toBe(`stopped`);
        expect(await withDeadline(async () => 7, 1_000)).toBe(7);
        expect(jest.getTimerCount()).toBe(0);
    });
});

describe(`pollUntil`, () => {
    it(`probes before consulting the clock, then every interval until the check passes or the deadline does`, async () => {
        let answers = 0;
        const passes = pollUntil(() => ++answers >= 3, { intervalMs: 50, timeoutMs: 10_000 });
        expect(answers).toBe(1);
        await advanceTimersByTimeAsync(100);
        expect(await passes).toBe(true);

        const onRetry = jest.fn();
        const missed = pollUntil(() => false, { intervalMs: 50, timeoutMs: 120, onRetry });
        await advanceTimersByTimeAsync(200);
        expect(await missed).toBe(false);
        // Said only when another probe is coming, so not for the attempt that gave up.
        expect(onRetry).toHaveBeenCalledTimes(3);

        await expect(pollUntil(() => true, { intervalMs: 50, timeoutMs: 0 })).resolves.toBe(true);
    });

    it(`answers false on abort, and propagates a throwing check`, async () => {
        const controller = new AbortController();
        const aborted = pollUntil(() => false, { intervalMs: 50, timeoutMs: 10_000, signal: controller.signal });
        await advanceTimersByTimeAsync(10);
        controller.abort();
        expect(await aborted).toBe(false);
        const throws = (): boolean => {
            throw new Error(`gone`);
        };
        await expect(pollUntil(throws, { intervalMs: 50, timeoutMs: 10_000 })).rejects.toThrow(`gone`);
    });
});

describe(`pollFor`, () => {
    it(`probes every interval until one answers, through a throw when told to`, async () => {
        const answers = [undefined, new Error(`blip`), `landed`];
        const probe = jest.fn(async () => {
            const answer = answers.shift();
            if (answer instanceof Error) {
                throw answer;
            }
            return answer;
        });
        const found = pollFor(probe, { intervalMs: 50, until: Date.now() + 10_000, delayFirst: true, retryOnError: true });
        await advanceTimersByTimeAsync(49);
        expect(probe).not.toHaveBeenCalled();
        await advanceTimersByTimeAsync(101);
        expect(await found).toEqual({ kind: `found`, value: `landed` });
        const throws = (): Promise<undefined> => Promise.reject(new Error(`gone`));
        await expect(pollFor(throws, { intervalMs: 50, until: Date.now() + 10_000 })).rejects.toThrow(`gone`);
    });

    it(`expires at the deadline itself, not on the first tick after it, or at the probe cap`, async () => {
        const nothing = jest.fn(async () => undefined);
        const deadline = outcomeOf(pollFor(nothing, { intervalMs: 3_000, until: Date.now() + 4_000 }));
        await advanceTimersByTimeAsync(3_999);
        expect(deadline.settled()).toBe(false);
        await advanceTimersByTimeAsync(1);
        expect(await deadline.value).toEqual({ kind: `expired` });

        nothing.mockClear();
        const slept: number[] = [];
        const wait = async (ms: number): Promise<void> => void slept.push(ms);
        expect(await pollFor(nothing, { intervalMs: 500, until: Infinity, maxProbes: 3, wait })).toEqual({ kind: `expired` });
        expect(nothing).toHaveBeenCalledTimes(3);
        expect(slept).toEqual([500, 500]);
    });

    it(`ends the moment its signal aborts, and drops an answer that arrives after`, async () => {
        const controller = new AbortController();
        const options = { intervalMs: 3_000, until: Date.now() + 60_000, signal: controller.signal };
        const { promise: answer, resolve } = Promise.withResolvers<string>();
        const waiting = pollFor(async () => undefined, options);
        const reading = pollFor(() => answer, options);
        await advanceTimersByTimeAsync(10);
        controller.abort();
        resolve(`too late`);
        expect(await Promise.all([waiting, reading])).toEqual([{ kind: `aborted` }, { kind: `aborted` }]);
    });
});

describe(`retry`, () => {
    const failing = (until: number) =>
        jest.fn(async (attempt: number) => {
            if (attempt < until) {
                throw new Error(`blip ${attempt}`);
            }
            return `ok`;
        });

    it(`tries again after each wait until the task resolves, or rethrows the last failure when the tries run out`, async () => {
        const slept: number[] = [];
        const wait = async (ms: number): Promise<void> => void slept.push(ms);
        const delayMs = (attempt: number): number => attempt * 100;
        await expect(retry(failing(3), { attempts: 5, delayMs, wait })).resolves.toBe(`ok`);
        expect(slept).toEqual([100, 200]);
        await expect(retry(failing(3), { attempts: 2, delayMs, wait })).rejects.toThrow(`blip 2`);
        expect(slept).toEqual([100, 200, 100]);
    });

    it(`stops in the wait when the signal aborts, rejecting with the abort's reason as fetch would`, async () => {
        const controller = new AbortController();
        const task = failing(Infinity);
        const result = outcomeOf(retry(task, { attempts: Infinity, delayMs: () => 5_000, signal: controller.signal }));
        await advanceTimersByTimeAsync(10);
        controller.abort();
        expect(await result.value).toMatchObject({ name: `AbortError` });
        expect(task).toHaveBeenCalledTimes(1);
        // A try the abort itself cut off speaks for itself, and is the last.
        await expect(retry(task, { attempts: 5, delayMs: () => 10, signal: controller.signal })).rejects.toThrow(`blip 1`);
    });
});

describe(`createBackoff`, () => {
    it(`doubles from the floor to the cap, and earns the floor back on a reset or a run past stableMs`, () => {
        // random()=1 reads each rung's ceiling, the top of its draw.
        const ladder = createBackoff({ floorMs: 1_000, capMs: 5_000, stableMs: 60_000, random: () => 1 });
        expect([ladder.next(), ladder.next(100), ladder.next(59_999), ladder.next()]).toEqual([2_000, 4_000, 5_000, 5_000]);
        expect([ladder.next(60_000), ladder.next()]).toEqual([2_000, 4_000]);
        ladder.reset();
        expect(ladder.next()).toBe(2_000);
    });

    // Every client of a restarted daemon drops on the same tick; a ladder nobody gave a `random` must still spread them.
    it(`jitters each wait between the floor and the rung's ceiling by default`, () => {
        const draw = jest.spyOn(Math, `random`).mockReturnValue(0.25);
        try {
            const ladder = createBackoff({ floorMs: 1_000, capMs: 30_000 });
            expect([ladder.next(), ladder.next()]).toEqual([1_250, 1_750]);
        } finally {
            draw.mockRestore();
        }
    });
});

describe(`narrate`, () => {
    const collect = async <T>(stream: AsyncGenerator<T>): Promise<T[]> => {
        const frames: T[] = [];
        for await (const frame of stream) {
            frames.push(frame);
        }
        return frames;
    };

    it(`yields every line in order, those said while nobody was reading included, then one terminal frame`, async () => {
        const stream = narrate(
            async (onLine) => {
                onLine(`pulling`, { event: 1 });
                onLine(`extracting`);
                await sleep(50);
                onLine(`late`);
                return `up`;
            },
            (outcome) => outcome,
        );
        const frames: Promise<object[]> = collect(stream);
        await advanceTimersByTimeAsync(50);
        expect(await frames).toEqual([
            { kind: `line`, text: `pulling`, event: 1 },
            { kind: `line`, text: `extracting` },
            { kind: `line`, text: `late` },
            { ok: true, value: `up` },
        ]);
    });

    it(`reports a rejection as the terminal frame, keeping the lines that came before it`, async () => {
        const stream = narrate(
            async (onLine) => {
                onLine(`starting`);
                throw new Error(`no such image`);
            },
            (outcome) => outcome,
        );
        expect(await collect(stream)).toEqual([
            { kind: `line`, text: `starting` },
            { ok: false, error: `no such image` },
        ]);
    });
});

describe(`whenAborted`, () => {
    it(`runs the handler once: synchronously for a signal already aborted, else on the abort unless disposed`, () => {
        const controller = new AbortController();
        const live = jest.fn();
        const dropped = jest.fn();
        const dispose = whenAborted(controller.signal, live);
        whenAborted(controller.signal, dropped)();
        whenAborted(undefined, dropped)();
        expect(live).not.toHaveBeenCalled();
        controller.abort();
        dispose();
        expect(live).toHaveBeenCalledTimes(1);
        expect(dropped).not.toHaveBeenCalled();
        // An abort event is never replayed: a bare listener here dropped a Stop clicked during a provider's handshake.
        const after = jest.fn();
        whenAborted(controller.signal, after)();
        expect(after).toHaveBeenCalledTimes(1);
    });
});

describe(`watchQueue`, () => {
    it(`yields what was pushed in order, wakes a waiting reader, and drains before an abort ends it`, async () => {
        const abort = new AbortController();
        const watch = watchQueue<number>({ signal: abort.signal, until: Date.now() + 60_000, longestMs: 60_000 });
        const reader = watch.drain();
        const first = reader.next();
        watch.push(1);
        expect(await first).toEqual({ done: false, value: 1 });
        watch.push(2);
        abort.abort();
        expect(await reader.next()).toEqual({ done: false, value: 2 });
        expect(await reader.next()).toEqual({ done: true, value: undefined });
    });

    it.each([
        { ends: `until`, untilMs: 1_000, longestMs: 60_000, at: 1_000 },
        { ends: `longestMs`, untilMs: 3_600_000, longestMs: 60_000, at: 60_000 },
    ])(`ends at $ends when that comes first`, async ({ untilMs, longestMs, at }) => {
        const end = outcomeOf(
            watchQueue<number>({ until: Date.now() + untilMs, longestMs })
                .drain()
                .next(),
        );
        await advanceTimersByTimeAsync(at - 1);
        expect(end.settled()).toBe(false);
        await advanceTimersByTimeAsync(1);
        expect(await end.value).toEqual({ done: true, value: undefined });
    });
});

describe(`Latest`, () => {
    it(`aborts only the attempt before when the next one starts`, () => {
        const latest = new Latest();
        const first = latest.next();
        const second = latest.next();
        expect([first.aborted, second.aborted]).toEqual([true, false]);
        expect([latest.isCurrent(first), latest.isCurrent(second)]).toEqual([false, true]);
        // A superseded attempt's `finally` leaves the newer one alone, and a finished one is let go, not aborted.
        latest.done(first);
        expect(latest.current).toBe(second);
        latest.done(second);
        expect([latest.current, second.aborted]).toEqual([undefined, false]);
    });

    it(`follows a parent signal, and stops the current attempt on dispose`, () => {
        const latest = new Latest();
        const parent = new AbortController();
        const child = latest.next(parent.signal);
        parent.abort();
        expect([child.aborted, latest.isCurrent(child)]).toEqual([true, false]);
        const next = latest.next();
        latest.dispose();
        expect([next.aborted, latest.current]).toEqual([true, undefined]);
    });
});

describe(`anySignal`, () => {
    it(`aborts with the first of its signals and that one's reason, skipping undefined ones`, () => {
        const b = new AbortController();
        const linked = anySignal(new AbortController().signal, undefined, b.signal);
        b.abort(`because`);
        expect(linked.reason).toBe(`because`);
        expect(anySignal().aborted).toBe(false);
    });
});

describe(`startPeriodic`, () => {
    it.each([
        { warmupMs: 1_000, first: 1_000 },
        { warmupMs: undefined, first: 100 },
        { warmupMs: 0, first: 0 },
    ])(`starts after $first ms for a warm-up of $warmupMs, then runs every interval`, async ({ warmupMs, first }) => {
        const run = jest.fn();
        const loop = startPeriodic({ everyMs: 100, run, ...(warmupMs === undefined ? {} : { warmupMs }) });
        if (first > 0) {
            await advanceTimersByTimeAsync(first - 1);
            expect(run).not.toHaveBeenCalled();
            await advanceTimersByTimeAsync(1);
        }
        expect(run).toHaveBeenCalledTimes(1);
        await advanceTimersByTimeAsync(200);
        expect(run).toHaveBeenCalledTimes(3);
        loop.dispose();
    });

    it(`skips a tick that finds the last run still going, and runNow joins it`, async () => {
        const gate = Promise.withResolvers<void>();
        const run = jest.fn(() => gate.promise);
        const loop = startPeriodic({ warmupMs: 0, everyMs: 100, run });
        await advanceTimersByTimeAsync(350);
        expect(loop.running).toBe(true);
        const joined = loop.runNow();
        expect(run).toHaveBeenCalledTimes(1);
        gate.resolve();
        await joined;
        expect(loop.running).toBe(false);
        await advanceTimersByTimeAsync(50);
        expect(run).toHaveBeenCalledTimes(2);
        loop.dispose();
    });

    it(`stops for good on dispose, warm-up included, and aborts the run's signal`, async () => {
        const waiting = jest.fn();
        startPeriodic({ warmupMs: 1_000, everyMs: 100, run: waiting }).dispose();
        let seen: AbortSignal | undefined;
        const running = jest.fn((signal: AbortSignal) => {
            seen = signal;
        });
        const loop = startPeriodic({ warmupMs: 0, everyMs: 100, run: running });
        loop.dispose();
        expect(seen?.aborted).toBe(true);
        await advanceTimersByTimeAsync(5_000);
        await loop.runNow();
        expect(waiting).not.toHaveBeenCalled();
        expect(running).toHaveBeenCalledTimes(1);
    });

    it(`hands a failed run to onError and carries on, until its signal disposes it`, async () => {
        const failures: unknown[] = [];
        const controller = new AbortController();
        startPeriodic({
            warmupMs: 0,
            everyMs: 100,
            signal: controller.signal,
            onError: (error) => failures.push(error),
            run: () => {
                throw new Error(`tick`);
            },
        });
        await advanceTimersByTimeAsync(100);
        controller.abort();
        await advanceTimersByTimeAsync(1_000);
        expect(failures).toHaveLength(2);
    });
});

describe(`retryAfterMs`, () => {
    const now = Date.parse(`2026-01-01T00:00:00Z`);

    it.each([
        [new Headers({ "retry-after": `30` }), 30_000],
        [` 0 `, 0],
        [`Thu, 01 Jan 2026 00:01:00 GMT`, 60_000],
        [`Wed, 31 Dec 2025 23:00:00 GMT`, 0],
        [`7200`, 3_600_000],
        [new Headers(), undefined],
        [null, undefined],
        [``, undefined],
        [`soon`, undefined],
        [`-5`, undefined],
    ])(`reads %p as %p`, (source, ms) => {
        expect(retryAfterMs(source, { now, capMs: 3_600_000 })).toBe(ms);
    });
});
