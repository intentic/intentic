import { runBackgroundLoader, type LoaderBeat, type LoaderGates, type PaceChange } from "./backgroundLoader";
import type { WarmBand, WarmTask } from "./warmPlan";

// The loop is driven by hand: every idle callback, wait and change is released by the test, not slept through.

// A macrotask: lets every microtask a release queues finish before the following assertion.
const drained = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

const stops: (() => void)[] = [];
afterEach(() => {
    for (const stop of stops.splice(0)) {
        stop();
    }
});

const running = (plan: () => readonly WarmTask[], gates: Partial<LoaderGates> = {}) => {
    let releaseIdle: (() => void) | undefined;
    let releaseChange: ((how: PaceChange) => void) | undefined;
    let clock = 0;
    let stopped = false;
    const waits: number[] = [];
    const changes: (number | undefined)[] = [];
    const beats: LoaderBeat[] = [];
    void runBackgroundLoader(
        plan,
        { paused: () => false, busy: () => false, ...gates },
        {
            idle: () => new Promise<void>((resolve) => (releaseIdle = resolve)),
            // Recorded, not honoured: the loop waits on `idle`, which the test releases.
            wait: (ms) => {
                waits.push(ms);
                return Promise.resolve();
            },
            now: () => clock,
            change: (ms) => {
                changes.push(ms);
                return new Promise<PaceChange>((resolve) => (releaseChange = resolve));
            },
        },
        () => stopped,
        (beat) => void beats.push(beat),
    );
    const stop = (): void => {
        stopped = true;
    };
    stops.push(stop);
    return {
        // Every wait the loop asked for, and every wait for a change by the time it gave it (undefined: no time at all).
        waits,
        changes,
        outcomes: () => beats.map((beat) => beat.outcome),
        // Whether the loop is waiting on an idle callback: it has a beat to take.
        beating: () => releaseIdle !== undefined,
        advance: (ms: number) => {
            clock += ms;
        },
        stop,
        // Release that many idle callbacks, one after the other.
        step: async (times = 1) => {
            for (let beat = 0; beat < times; beat += 1) {
                releaseIdle?.();
                releaseIdle = undefined;
                await drained();
            }
        },
        // End the loop's wait for a change: something moved, or the time it gave the wait ran out.
        settle: async (how: PaceChange = `changed`) => {
            releaseChange?.(how);
            releaseChange = undefined;
            await drained();
        },
    };
};

// have() flips true once read() runs, as the cache a real source fills does; read() appends its key to the log.
const task = (log: string[], key: string, band: WarmBand = `now`, onRead: () => void = () => undefined): WarmTask => {
    let held = false;
    return {
        key,
        band,
        have: () => held,
        read: () => {
            onRead();
            log.push(key);
            held = true;
            return Promise.resolve();
        },
    };
};

const never = (key: string, read: () => Promise<void>): WarmTask => ({ key, band: `now`, have: () => false, read });

it(`reads one thing a beat, in the plan's order, skipping what is in hand and resting as long as the last read cost`, async () => {
    const read: string[] = [];
    const plan = [
        { ...never(`held`, () => Promise.reject(new Error(`must not be read`))), have: () => true },
        task(read, `a`, `now`, () => loader.advance(900)),
        task(read, `b`, `near`),
    ];
    const loader = running(() => plan);
    await loader.step();
    expect(read).toEqual([`a`]);
    expect(loader.waits).toEqual([900]);
    await loader.step();
    expect(read).toEqual([`a`, `b`]);
});

it(`stands aside while the app is busy, though not forever for a request that never lands`, async () => {
    const read: string[] = [];
    let busy = true;
    const plan = [task(read, `a`), task(read, `b`)];
    const loader = running(() => plan, { busy: () => busy });
    await loader.step(2);
    expect(read).toEqual([]);
    busy = false;
    await loader.step();
    expect(read).toEqual([`a`]);

    // Caps at ten yields before proceeding anyway.
    busy = true;
    await loader.step(10);
    expect(read).toEqual([`a`]);
    await loader.step();
    expect(read).toEqual([`a`, `b`]);
});

// On a board in use a push marks one section's read as moved every few seconds. Read again at the head of the plan each
// time, it kept the cards behind it from ever being read; its old answer is there to draw from meanwhile.
it(`reads a section's answer again only once nothing behind it is still unread`, async () => {
    const read: string[] = [];
    const moving: WarmTask = { ...task(read, `review`, `rail`), have: () => read.at(-1) === `review` };
    const plan = [moving, task(read, `card 1`, `near`), task(read, `card 2`, `near`)];
    const loader = running(() => plan);
    await loader.step(4);
    expect(read).toEqual([`review`, `card 1`, `card 2`, `review`]);
});

it(`reads a few sections at once, and everything else one at a time`, async () => {
    const read: string[] = [];
    const plan = [...[`a`, `b`, `c`, `d`].map((key) => task(read, key, `rail`)), task(read, `card 1`, `near`), task(read, `card 2`, `near`)];
    const loader = running(() => plan);
    await loader.step();
    expect(read).toEqual([`a`, `b`, `c`]);
    await loader.step();
    expect(read).toEqual([`a`, `b`, `c`, `d`]);
    await loader.step();
    expect(read).toEqual([`a`, `b`, `c`, `d`, `card 1`]);
});

// An extension's backend that is down fails its section's read every time it is asked.
it(`goes on past a read that fails, and tries it again after a minute`, async () => {
    const read: string[] = [];
    const down = never(`down`, () => {
        read.push(`down`);
        return Promise.reject(new Error(`the backend host exited`));
    });
    const plan = [down, task(read, `card 1`, `near`), task(read, `card 2`, `near`)];
    const loader = running(() => plan);
    await loader.step(3);
    expect(read).toEqual([`down`, `card 1`, `card 2`]);
    loader.advance(60_000);
    await loader.step();
    await loader.settle(`elapsed`);
    await loader.step();
    expect(read).toEqual([`down`, `card 1`, `card 2`, `down`]);
});

it(`takes no beat while nobody is looking, nor while every wish is in hand, until a change gives it something to read`, async () => {
    const read: string[] = [];
    let looking = false;
    const plan = [task(read, `a`)];
    const loader = running(() => plan, { paused: () => !looking });
    await loader.step();
    await loader.settle();
    expect(loader.beating()).toBe(false);
    expect(loader.outcomes()).toEqual([`paused`]);

    looking = true;
    await loader.settle();
    await loader.step(2);
    expect(read).toEqual([`a`]);
    expect(loader.outcomes()).toEqual([`paused`, `read`, `idle`]);
    // Nothing rests, so nothing is timed; hiding, coming back, or a change that wants nothing new takes no beat either.
    expect(loader.changes.at(-1)).toBeUndefined();
    for (const next of [false, true, true]) {
        looking = next;
        await loader.settle();
        expect(loader.beating()).toBe(false);
    }

    plan.push(task(read, `b`));
    await loader.settle();
    await loader.step();
    expect(read).toEqual([`a`, `b`]);
});

it(`leaves a wish it filled alone once the cache collects it, and reads it again once invalidated`, async () => {
    const read: string[] = [];
    let held = false;
    let cached = false;
    const modules: WarmTask = {
        key: `modules`,
        band: `rail`,
        have: () => held,
        cached: () => cached,
        read: () => {
            read.push(`modules`);
            held = true;
            cached = true;
            return Promise.resolve();
        },
    };
    const loader = running(() => [modules]);
    await loader.step(2);
    expect(read).toEqual([`modules`]);

    // Collected to save memory: not a change in what it holds, so not a reason to read it again.
    held = false;
    cached = false;
    await loader.settle();
    expect(loader.beating()).toBe(false);

    // Fetched again by its screen, then invalidated: present and stale, which is a reason.
    cached = true;
    await loader.settle();
    await loader.step();
    expect(read).toEqual([`modules`, `modules`]);
});

it(`drops a failed read rather than retrying it, and sleeps off a run of them`, async () => {
    const plan = [`a`, `b`, `c`].map((key) => never(key, () => Promise.reject(new Error(`daemon said no`))));
    const loader = running(() => plan);
    await loader.step(3);
    expect(loader.outcomes()).toEqual([`failed`, `failed`, `failed`]);
    expect(loader.waits.at(-1)).toBe(30_000);
});

// The app can no longer build a wish like the first, but an extension can.
it(`sets aside a wish that reads cleanly and is still not in hand, instead of reading it forever`, async () => {
    const read: string[] = [];
    const plan = [never(`never-settles`, async () => void read.push(`never-settles`)), task(read, `settles`)];
    const loader = running(() => plan);
    await loader.step(3);
    expect(read).toEqual([`never-settles`, `settles`]);
    expect(loader.outcomes()).toEqual([`stalled`, `read`, `idle`]);
    // Waits for the moment it may be tried again, not a beat sooner.
    expect(loader.changes).toEqual([60_000]);

    loader.advance(60_000);
    await loader.settle(`elapsed`);
    await loader.step();
    expect(read).toEqual([`never-settles`, `settles`, `never-settles`]);
});

it(`stops between beats without reading what it was about to`, async () => {
    const read: string[] = [];
    const loader = running(() => [task(read, `a`)]);
    loader.stop();
    await loader.step();
    expect(read).toEqual([]);
});
