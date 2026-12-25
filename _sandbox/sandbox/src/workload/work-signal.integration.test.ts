import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { waitFor } from "@intentic/testing/bun";
import { startWorkSignal, type WorkSignal, workSignalBody, type WorkSignalDeps } from "./work-signal.js";

// The file the host's keeper reads before it restarts a sandbox: the count it says must be the count that runs now.

let dir: string;
let signal: WorkSignal | undefined;
beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "work-signal-"));
});
afterEach(() => {
    signal?.stop();
    signal = undefined;
    rmSync(dir, { recursive: true, force: true });
});

// A signal over a file in a directory not there yet, on a clock the test moves, and what the file says.
const signalling = (deps: Pick<WorkSignalDeps, "working"> & Partial<WorkSignalDeps>) => {
    const path = join(dir, "run", "work.json");
    const clock = { now: 1_000 };
    const started = startWorkSignal({ events: { subscribe: () => () => undefined }, logger: { warn: () => undefined }, path, now: () => clock.now, ...deps });
    signal = started;
    return { clock, tick: started.tick, said: () => JSON.parse(readFileSync(path, "utf8")) as { liveTurns: number; at: number; [fact: string]: unknown } };
};

test("the body is one JSON line ic reads with serde: the count first, then only the facts there are", () => {
    expect(workSignalBody(2, 5)).toBe('{"liveTurns":2,"at":5}\n');
    // 0 is an answer the keeper reads (nobody here, no work this boot); a busy sandbox's absent quietSince stays absent.
    expect(workSignalBody(0, 5, undefined, { quietSince: 3, nextWakeAt: 9, personAt: 0, activeAt: 0, workedAt: 0 })).toBe(
        '{"liveTurns":0,"at":5,"quietSince":3,"nextWakeAt":9,"personAt":0,"activeAt":0,"workedAt":0}\n',
    );
    expect(workSignalBody(0, 5, undefined, { keepAwake: true })).toBe('{"liveTurns":0,"at":5,"keepAwake":true}\n');
    // 2026-10-05: the keeper sees a restart storm as the daemon does.
    expect(workSignalBody(1, 9, { bootedAt: 8, previousBootAt: 4, bootsInWindow: 3, storm: true, restartAskedAt: 3 })).toBe(
        '{"liveTurns":1,"at":9,"bootedAt":8,"previousBootAt":4,"bootsInWindow":3,"restartStorm":true,"lastRestartAt":3}\n',
    );
});

test("a changed count is written with this boot's facts; an unchanged one only once its stamp is a minute old, so `at` tells live from left behind", async () => {
    let live = 2;
    const { clock, tick, said } = signalling({ working: () => live, boot: async () => ({ bootedAt: 700, bootsInWindow: 1, storm: false }) });
    await tick();
    expect(said()).toEqual({ liveTurns: 2, at: 1_000, bootedAt: 700, bootsInWindow: 1, restartStorm: false });
    live = 0;
    clock.now = 2_000;
    await tick();
    expect(said()).toMatchObject({ liveTurns: 0, at: 2_000 });
    clock.now = 61_999;
    await tick();
    expect(said().at).toBe(2_000);
    clock.now = 62_000;
    await tick();
    expect(said().at).toBe(62_000);
});

test("a daemon with nowhere to write says so once, and keeps running", async () => {
    const warn = jest.fn();
    const { clock, tick } = signalling({ working: () => 0, logger: { warn }, path: "/proc/no-such-dir/work.json" });
    await tick();
    clock.now += 120_000;
    await tick();
    expect(warn).toHaveBeenCalledTimes(1);
});

// Writes are chained so a stale count never lands after a fresher one; a tick that threw must not leave that chain
// rejected, or the host would read the last count before it forever.
test("a tick that throws loses only itself: the next one still writes", async () => {
    const counts = [1, new Error("registry mid-swap"), 2];
    const { tick, said } = signalling({
        working: () => {
            const count = counts.shift();
            if (typeof count !== "number") {
                throw count;
            }
            return count;
        },
    });
    // The first count is written as it starts.
    await expect(tick()).rejects.toThrow("registry mid-swap");
    await tick();
    expect(said()).toEqual({ liveTurns: 2, at: 1_000 });
});

// A spawned child's turn, a land's lease or an extension's hold announces no run.started; each comes in through
// `changes` and is written at once, where it used to wait for a 10 s poll.
test("a change signal writes the new count at once, with no poll behind it", async () => {
    let live = 0;
    const listeners = new Set<() => void>();
    const { tick, said } = signalling({
        working: () => live,
        changes: [
            (listener) => {
                listeners.add(listener);
                return () => listeners.delete(listener);
            },
        ],
    });
    await tick();
    live = 1;
    listeners.forEach((listener) => listener());
    await waitFor(() => expect(said().liveTurns).toBe(1));
    signal?.stop();
    expect(listeners.size).toBe(0);
});
