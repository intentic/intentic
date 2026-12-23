import type { BootProgress } from "@intentic/sandbox-contract/events/system-events";
import { bootLines, type WaitInput, waitReading, wakeShare } from "./waitReading";
import { UNLEARNED } from "./wakePace";

// Opening a sleeping sandbox passed through a card with a paragraph, then another over twenty-one boot steps, then the
// page. It is one wait to the reader, so one title and one ring carry it, whatever machinery is at work underneath.

type Steps = BootProgress["steps"];
const steps = (done: number, total: number): Steps =>
    Array.from({ length: total }, (_, index) => ({ key: `s${index}`, label: `Step ${index}`, state: index < done ? `done` : `pending`, ...(index < done ? { ms: 1_240 } : {}) }));

const input = (over: Partial<WaitInput> = {}): WaitInput => ({
    words: undefined,
    name: `acme`,
    wake: true,
    expected: true,
    booting: false,
    steps: [],
    elapsedMs: 2_000,
    pace: UNLEARNED.own,
    ...over,
});

describe(`a sandbox waking`, () => {
    it(`has one title from the press to the end of its boot, whatever is seen of it halfway`, () => {
        const seen = [
            input(),
            input({ words: { title: `Reconnecting to acme…`, waiting: true, awaits: `answer` } }),
            input({ words: { title: `acme is busy`, body: `It's short on memory right now.`, waiting: true, awaits: `answer` } }),
            input({ booting: true, steps: steps(0, 21) }),
            input({ booting: true, steps: steps(20, 21) }),
        ].map(waitReading);
        expect(seen.map((reading) => reading?.title)).toEqual(Array.from({ length: 5 }, () => `Waking acme`));
        expect(seen.every((reading) => reading?.line === undefined && reading?.late === false && reading.waking)).toBe(true);
    });

    it(`says how long only where that is worth reading`, () => {
        expect(waitReading(input({ pace: UNLEARNED.own }))?.line).toBeUndefined();
        expect(waitReading(input({ pace: UNLEARNED.hosted }))?.line).toBe(`Usually about 20 seconds`);
    });

    it(`says it is late once it is, and only then offers what is behind it`, () => {
        const late = waitReading(input({ elapsedMs: UNLEARNED.own.lateMs }));
        expect(late).toMatchObject({ title: `Waking acme`, line: `Taking longer than usual`, late: true });
        expect(waitReading(input({ elapsedMs: UNLEARNED.own.lateMs - 1 }))?.late).toBe(false);
    });

    it(`gives way to a cause of its own, and to a verdict`, () => {
        const offline = { title: `You're offline`, body: `acme is fine.`, waiting: true, awaits: `cause` } as const;
        expect(waitReading(input({ words: offline }))).toMatchObject({ title: `You're offline`, line: `acme is fine.`, waking: false });
        expect(waitReading(input({ words: { title: `rog couldn't wake acme`, body: `Starting it failed.`, waiting: false } }))).toBeUndefined();
    });

    it(`stops being called a wake once it is no longer expected, unless its machine still says it is one`, () => {
        const reconnecting = { title: `Reconnecting to acme…`, waiting: true, awaits: `answer` } as const;
        expect(waitReading(input({ expected: false, words: reconnecting }))?.title).toBe(`Reconnecting to acme…`);
        const machine = { title: `Waking acme`, waiting: true, awaits: `wake` } as const;
        expect(waitReading(input({ wake: false, expected: false, words: machine }))).toMatchObject({ title: `Waking acme`, waking: true });
    });
});

it(`keeps a boot nobody slept through under the title it was opened with`, () => {
    const booting = input({ wake: false, booting: true, steps: steps(3, 21) });
    expect(waitReading({ ...booting, words: { title: `Restarting acme`, waiting: true } })?.title).toBe(`Restarting acme`);
    expect(waitReading(booting)?.title).toBe(`Opening acme`);
});

it(`puts no length on a wait nothing can time, and calls it late once it has outlasted a blip`, () => {
    const words = { title: `acme is busy`, body: `It's waiting on its disk.`, waiting: true, awaits: `answer`, wait: { elapsedMs: 3_000 } } as const;
    expect(waitReading(input({ wake: false, words }))).toMatchObject({ share: undefined, late: false });
    expect(waitReading(input({ wake: false, words, elapsedMs: 15_000 }))?.late).toBe(true);
});

describe(`the ring`, () => {
    it(`only grows, through the start and the boot after it`, () => {
        const pace = UNLEARNED.own;
        const shares = [
            ...[0, 1_000, 2_000, 4_000].map((elapsedMs) => wakeShare({ booting: false, steps: [], elapsedMs, pace })),
            ...[0, 7, 14, 21].map((done, index) => wakeShare({ booting: true, steps: steps(done, 21), elapsedMs: 4_200 + index * 500, pace })),
        ];
        expect(shares).toEqual(shares.toSorted((a, b) => a - b));
        expect(shares[0]).toBe(0);
        expect(shares.at(-1)).toBeLessThan(1);
    });

    it(`is well past half once the sandbox answers, however soon that was`, () => {
        expect(wakeShare({ booting: true, steps: [], elapsedMs: 300, pace: UNLEARNED.built })).toBeGreaterThanOrEqual(0.7);
    });
});

it(`lists the boot down to the step it is at, with what each took`, () => {
    expect(
        bootLines([
            { key: `a`, label: `Reading settings`, state: `done`, ms: 1_476 },
            { key: `b`, label: `Linking ssh hosts`, state: `failed`, ms: 12 },
            { key: `c`, label: `Loading conversations`, state: `running` },
            { key: `d`, label: `Starting previews`, state: `pending` },
        ]),
    ).toEqual([`Reading settings: 1.5s`, `Linking ssh hosts: 0.0s (failed)`, `Loading conversations: running`]);
});
