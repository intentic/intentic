import { readdirSync, readFileSync } from "node:fs";
import { ceilingBytes, heldBytes } from "../../../scripts/lib/memory-ceiling.mjs";

// A break can take the end off a loop that fills an array. On 2026-12-31 one such run held 5.1 GB within seconds, and the
// sandbox stalled until its guard killed it, so a broken run may hold little more than the same tests did unbroken, and is
// looked at five times a second.
const EVERY_MS = 200;
const MORE_BYTES = 512 * 1024 ** 2;

/** What a broken run may hold, for tests that held `peakBytes` at most unbroken. */
export const brokenCeiling = (peakBytes: number): number => Math.min(ceilingBytes() || Number.POSITIVE_INFINITY, MORE_BYTES + 2 * peakBytes);

const childrenOf = (pid: number): number[] => {
    try {
        return readdirSync(`/proc/${String(pid)}/task`).flatMap((thread) =>
            readFileSync(`/proc/${String(pid)}/task/${thread}/children`, "utf8")
                .split(" ")
                .filter(Boolean)
                .map(Number),
        );
    } catch {
        // it ended while it was being read
        return [];
    }
};

// Only the run's own processes are read, not all of /proc, or looking this often would cost more than the runs.
const mostHeld = (pid: number): number => Math.max(heldBytes(pid), ...childrenOf(pid).map(mostHeld));

export interface MemoryWatch {
    /** Watches a process and all below it, and calls `kill` once one holds more than `ceiling`. Answers with how to stop, which says the most any one held. */
    readonly started: (pid: number, ceiling: number, kill: () => void) => () => number;
    readonly end: () => void;
}

export const watchTrials = (): MemoryWatch => {
    const runs = new Map<number, { readonly ceiling: number; readonly kill: () => void; peak: number }>();
    const timer = setInterval(() => {
        for (const [pid, run] of runs) {
            run.peak = Math.max(run.peak, mostHeld(pid));
            if (run.peak > run.ceiling) {
                run.kill();
            }
        }
    }, EVERY_MS);
    timer.unref();
    return {
        started: (pid, ceiling, kill) => {
            const run = { ceiling, kill, peak: 0 };
            runs.set(pid, run);
            return () => {
                runs.delete(pid);
                return run.peak;
            };
        },
        end: () => clearInterval(timer),
    };
};
