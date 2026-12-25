import { realYield } from "@intentic/testing/bun";
import { advanceIdle, type IdleSample, LOCAL_MODEL_BUSY_TICKS_PER_MINUTE, whileModelsServe } from "./local-model-idle.js";

/* When a loaded model has stopped earning the memory it holds, decided from CPU samples alone. */

const NOW = 1_780_000_000_000;
const MINUTE = 60_000;
const IDLE = 30 * MINUTE;

const seen = (cpuTicks: number, busyAt: number, sampledAt = NOW - MINUTE): IdleSample => ({ cpuTicks, busyAt, sampledAt });
const sweep = (before: IdleSample | undefined, cpuTicks: number | undefined, idleMs = IDLE) => {
    const { next, idle } = advanceIdle(before === undefined ? new Map() : new Map([["qwen", before]]), cpuTicks === undefined ? new Map() : new Map([["qwen", cpuTicks]]), NOW, idleMs);
    return { busyAt: next.get("qwen")?.busyAt, unloads: idle.includes("qwen") };
};

test.each([
    // A daemon restart has no history; unloading on the first pass would undo a model someone is mid-turn with.
    ["a server first seen now starts its clock now", undefined, 9_999_999, { busyAt: NOW, unloads: false }],
    ["CPU that moved like a request resets the clock", seen(1_000, NOW - IDLE), 1_000 + LOCAL_MODEL_BUSY_TICKS_PER_MINUTE, { busyAt: NOW, unloads: false }],
    ["CPU that did not move keeps the clock", seen(1_000, NOW - 29 * MINUTE), 1_000, { busyAt: NOW - 29 * MINUTE, unloads: false }],
    ["a server past the window unloads", seen(1_000, NOW - IDLE), 1_000, { busyAt: NOW - IDLE, unloads: true }],
    // Five minutes between samples at four ticks a minute is twenty ticks: still housekeeping.
    ["a late sweep does not turn a trickle into a request", seen(1_000, NOW - 29 * MINUTE, NOW - 5 * MINUTE), 1_020, { busyAt: NOW - 29 * MINUTE, unloads: false }],
    ["a total that went backwards is a new process", seen(50_000, NOW - IDLE), 10, { busyAt: NOW, unloads: false }],
    ["a server that stopped drops its sample", seen(1_000, NOW - 10 * IDLE), undefined, { busyAt: undefined, unloads: false }],
])("%s", (_name, before, ticks, expected) => {
    expect(sweep(before, ticks)).toEqual(expected);
});

test("a window of zero switches unloading off rather than unloading everything", () => {
    expect(sweep(seen(1_000, NOW - 10 * IDLE), 1_000, 0).unloads).toBe(false);
});

test("an idle server's own housekeeping ticks are not work, so it still unloads", () => {
    // A quiet llama-server spends a few ticks every minute, forever.
    let samples: ReadonlyMap<string, IdleSample> = new Map([["qwen", seen(1_000, NOW - IDLE, NOW - IDLE)]]);
    let unloaded: readonly string[] = [];
    for (let minute = 1; minute <= 30; minute++) {
        const decision = advanceIdle(samples, new Map([["qwen", 1_000 + 4 * minute]]), NOW - IDLE + minute * MINUTE, IDLE);
        samples = decision.next;
        unloaded = decision.idle;
    }
    expect(unloaded).toEqual(["qwen"]);
});

// The panel manager's three facts the sweep's gate reads, held by hand: what runs, who hears a start, who waits on an end.
const panelsByHand = (running: readonly string[]) => {
    const live = new Set(running);
    const started = new Set<(key: string) => void>();
    const ends = new Map<string, Array<() => void>>();
    return {
        running: (key: string) => live.has(key),
        onStarted: (listener: (key: string) => void) => {
            started.add(listener);
            return () => void started.delete(listener);
        },
        whenEnded: (key: string) => (live.has(key) ? new Promise<void>((resolve) => ends.set(key, [...(ends.get(key) ?? []), resolve])) : Promise.resolve()),
        start: (key: string) => {
            live.add(key);
            started.forEach((listener) => listener(key));
        },
        end: (key: string) => {
            live.delete(key);
            ends.get(key)?.forEach((resolve) => resolve());
            ends.delete(key);
        },
    };
};

const serving = (running: readonly string[]) => {
    const panels = panelsByHand(running);
    const runs: string[] = [];
    const stop = whileModelsServe({ panels, modelKeys: async () => ["model-a", "model-b"] }, () => {
        runs.push("started");
        return () => runs.push("stopped");
    });
    const settled = async (): Promise<string[]> => {
        for (let i = 0; i < 5; i += 1) {
            await realYield();
        }
        return runs;
    };
    return { panels, stop, settled };
};

test("the sweep runs from the first model server's start to the last one's end, and never for another panel", async () => {
    const { panels, stop, settled } = serving([]);
    panels.start("site--web");
    expect(await settled()).toEqual([]);
    panels.start("model-a");
    panels.start("model-b");
    panels.end("model-a");
    expect(await settled()).toEqual(["started"]);
    panels.end("model-b");
    expect(await settled()).toEqual(["started", "stopped"]);
    stop();
});

test("a server adopted from the last daemon starts the sweep at once, and a reload, its stop heard after its start, keeps it", async () => {
    const { panels, stop, settled } = serving(["model-a"]);
    expect(await settled()).toEqual(["started"]);
    panels.end("model-a");
    panels.start("model-a");
    expect(await settled()).toEqual(["started"]);
    stop();
    expect(await settled()).toEqual(["started", "stopped"]);
});
