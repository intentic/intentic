import { performance } from "node:perf_hooks";
import type { BootProgress, BootStep } from "@intentic/sandbox-contract/events/system-events";
import type { Logger } from "pino";

// Tracks boot as named, declared steps rather than elapsed time, so a restart reads as progress instead of an outage.
// Declaring a chain closes the gate until finish() opens it; a tracker with no declared chain is converged from birth.
// A step that fails reads failed whichever kind it is: a fatal step's rejection then fails the boot (boot-failure.ts),
// a tolerated one is handed to its reporter and the chain goes on, so /health, /events and the host see the failure
// rather than a step marked done.

export interface BootTracker {
    // Resolves once the chain converges; data routes await it, /health and /events never do.
    readonly converged: Promise<void>;
    // Declares the chain, in the order it is shown, and closes the gate until finish(). Steps may overlap.
    declare(steps: readonly Pick<BootStep, "key" | "label">[]): void;
    // Runs one declared step, recording its state and elapsed time, and returns what `run` returns. A rejection marks
    // the step failed and still propagates.
    step<T>(key: string, run: () => Promise<T>): Promise<T>;
    // Runs a step boot can go on without: a rejection marks it failed, is handed to `failed`, and resolves.
    tolerate(key: string, run: () => Promise<void>, failed: (error: unknown) => void): Promise<void>;
    // The label of the step whose failure stops the boot; undefined while none has, a tolerated failure included.
    stoppedBy(): string | undefined;
    // Opens the gate: `converged` resolves and progress reads ready.
    finish(): void;
    progress(): BootProgress;
    // Fires on every transition and on finish, with the snapshot that transition produced.
    subscribe(listener: (progress: BootProgress) => void): () => void;
}

// Steps slower than this get their own log line; a healthy boot stays quiet.
const SLOW_STEP_MS = 1_000;

// What one boot spent its closed gate on, said once as it opens, so a slow one names its own cause. Steps overlap
// (bootstrap/chain/boot-order.ts), so their times add up to more than `gateMs`. `loopBusy` is the share of the gate the
// daemon's one thread was working, whatever for: near 1, the steps waited on that thread and not on their own work, which
// is what six steps of a 7.6 s boot had in common on 2026-12-23 while no line said so.
interface GateReading {
    readonly gateMs: number;
    readonly loopBusy: number;
    // From the last step's end to the gate opening: what the boot does there that is no step (main.ts).
    readonly afterStepsMs: number;
    // Each step's own time, slowest first.
    readonly stepMs: Readonly<Record<string, number>>;
    readonly failed?: readonly string[];
}

interface GateMeter {
    // The gate closed: what follows is measured from here.
    readonly closed: () => void;
    // A step ended; answers when, on the clock `performance.now()` reads.
    readonly stepEnded: () => number;
    readonly reading: (steps: readonly BootStep[]) => GateReading;
}

const createGateMeter = (): GateMeter => {
    let closedAt = performance.now();
    let closedLoop = performance.eventLoopUtilization();
    let lastStepEndedAt = closedAt;
    return {
        closed: () => {
            closedAt = performance.now();
            closedLoop = performance.eventLoopUtilization();
            lastStepEndedAt = closedAt;
        },
        stepEnded: () => (lastStepEndedAt = performance.now()),
        reading: (steps) => {
            const now = performance.now();
            const failed = steps.filter((step) => step.state === "failed").map((step) => step.key);
            return {
                gateMs: Math.round(now - closedAt),
                loopBusy: Number(performance.eventLoopUtilization(closedLoop).utilization.toFixed(2)),
                afterStepsMs: Math.round(now - lastStepEndedAt),
                stepMs: Object.fromEntries(steps.map((step) => [step.key, step.ms ?? 0] as const).toSorted(([, a], [, b]) => b - a)),
                ...(failed.length === 0 ? {} : { failed }),
            };
        },
    };
};

export const createBootTracker = (logger: Logger): BootTracker => {
    const startedAt = Date.now();
    let steps: BootStep[] = [];
    // The gate created by declare() and resolved by finish(); undefined means nothing has been declared.
    let gate: { readonly promise: Promise<void>; readonly open: () => void } | undefined;
    const meter = createGateMeter();
    let stoppedBy: string | undefined;
    const listeners = new Set<(progress: BootProgress) => void>();

    // A fresh object per snapshot: it goes onto a stream as a frame, and a shared mutable array would let a later
    // transition rewrite an already-yielded frame.
    const progress = (): BootProgress => ({
        ready: gate === undefined,
        startedAt,
        steps: steps.map((step) => ({ ...step })),
    });

    const broadcast = (): void => {
        const snapshot = progress();
        for (const listener of listeners) {
            listener(snapshot);
        }
    };

    const entry = (key: string): BootStep => {
        const found = steps.find((step) => step.key === key);
        if (found === undefined) {
            // An undeclared step would never show progress to the browser, so this is guarded at runtime, not by
            // review.
            throw new Error(`boot step '${key}' was run without being declared`);
        }
        return found;
    };

    const timed = async <T>(key: string, run: () => Promise<T>): Promise<T> => {
        const declared = entry(key);
        declared.state = "running";
        broadcast();
        const from = performance.now();
        try {
            return await run();
        } catch (error) {
            declared.state = "failed";
            throw error;
        } finally {
            declared.ms = Math.round(meter.stepEnded() - from);
            declared.state = declared.state === "failed" ? "failed" : "done";
            if (declared.ms > SLOW_STEP_MS) {
                logger.info({ step: key, ms: declared.ms }, "boot: slow step");
            }
            broadcast();
        }
    };

    return {
        get converged() {
            return gate?.promise ?? Promise.resolve();
        },
        declare: (declared) => {
            steps = declared.map(({ key, label }) => ({ key, label, state: "pending" }));
            let open!: () => void;
            const promise = new Promise<void>((resolve) => {
                open = resolve;
            });
            gate = { promise, open };
            meter.closed();
            broadcast();
        },
        step: async (key, run) => {
            try {
                return await timed(key, run);
            } catch (error) {
                // The first, since steps overlap: one that fails after it did not stop the boot.
                stoppedBy ??= steps.find((step) => step.key === key)?.label;
                throw error;
            }
        },
        tolerate: async (key, run, failed) => {
            await timed(key, run).catch(failed);
        },
        stoppedBy: () => stoppedBy,
        finish: () => {
            const open = gate?.open;
            if (open === undefined) {
                return;
            }
            gate = undefined;
            logger.info({ ms: Date.now() - startedAt, steps: steps.length, ...meter.reading(steps) }, "boot: converged");
            open();
            broadcast();
        },
        progress,
        subscribe: (listener) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
    };
};
