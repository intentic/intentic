import { performance } from "node:perf_hooks";
import { within } from "@intentic/base/async";
import { withCommandBounds } from "@intentic/base/git";
import { BOOT_AREAS, type BootArea, type BootAreaState } from "@intentic/sandbox-contract/protocol/boot-areas";
import type { BootProgress, BootStep } from "@intentic/sandbox-contract/events/system-events";
import type { Logger } from "pino";
import { areaState, areaWaits, bootFaults, type BootStepPlan, spokenTime, stepReach, type StepStanding } from "./boot-areas.js";
import { startStepClock } from "./step-clock.js";

// Tracks boot as named, declared steps rather than elapsed time, so a restart reads as progress instead of an outage.
// Declaring a chain closes every area; a tracker with no declared chain is open from birth.
// A step that fails reads failed whichever kind it is: a fatal step's rejection then fails the boot (boot-failure.ts),
// a tolerated one is handed to its reporter and the chain goes on, so /health, /events and the host see the failure
// rather than a step marked done.
//
// WHAT A DEADLINE DOES. A step past its deadline is named in the log and in the progress, always. With `byArea` (the
// rebuilt part `boot-areas`) it is also given up on: the git and tmux it runs are ended and it starts no more, and once it
// has come to an end it reads failed and what waits for it goes on. One that does not end is left behind where its own
// late end is harmless; where it is not (`keepsClosed`), nothing may start beside it, so its areas stay closed until it
// ends, and say why.
// With `byArea` an area opens once the steps it waits for are over; without, all of them open together at finish().

export interface BootTracker {
    // Resolves once every step is over; what waits for it waits for the whole boot.
    readonly converged: Promise<void>;
    // Whether an area opens on its own, ahead of the rest of the boot.
    readonly byArea: boolean;
    // Resolves once the area is open, whether or not one of its steps failed.
    opened(area: BootArea): Promise<void>;
    isOpen(area: BootArea): boolean;
    // What a request waits on: resolves once it may go on (undefined), or with why it cannot, where a step that could not be
    // stopped keeps its area closed. No area is the whole boot.
    admitted(area: BootArea | undefined): Promise<string | undefined>;
    // Declares the chain, in the order it is shown, and closes the areas until finish(). Steps may overlap.
    declare(steps: readonly BootStepPlan[]): void;
    // Runs one declared step, recording its state and elapsed time. A rejection marks the step failed and still
    // propagates; running out of time does not.
    step(key: string, run: () => Promise<void>): Promise<void>;
    // Runs a step boot can go on without: a rejection marks it failed, is handed to `failed`, and resolves.
    tolerate(key: string, run: () => Promise<void>, failed: (error: unknown) => void): Promise<void>;
    // The label of the step whose failure stops the boot; undefined while none has, a tolerated failure included.
    stoppedBy(): string | undefined;
    // Every step is over: `converged` resolves, every area is open and progress reads ready.
    finish(): void;
    progress(): BootProgress;
    // Fires on every transition and on finish, with the snapshot that transition produced.
    subscribe(listener: (progress: BootProgress) => void): () => void;
}

export interface BootTrackerOptions {
    readonly byArea?: boolean;
    // From giving up on a step to not waiting for its end any more. Longer than the runner takes to end a git that ignores
    // SIGTERM (base git child-run.ts), so a step whose git hung has ended by then.
    readonly stopGraceMs?: number;
}

const STOP_GRACE_MS = 15_000;

// What a step is given once one it waited for ran out of its time and was given up on. The same git or the same disk most
// likely stops it too, and a chain in which each waited out its own minutes would hold its areas for an hour. Thirteen
// times the slowest step measured (bootstrap/boot-chain.ts LIMITS).
const AFTER_A_HANG_MS = 30_000;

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

interface StepEnd {
    readonly failed: boolean;
    readonly error?: unknown;
    // It ran out of its time and was given up on, whatever it then came to.
    readonly late?: true;
}

export const createBootTracker = (logger: Logger, { byArea: asked = false, stopGraceMs = STOP_GRACE_MS }: BootTrackerOptions = {}): BootTracker => {
    let byArea = asked;
    const startedAt = Date.now();
    let plans: readonly BootStepPlan[] = [];
    let steps: BootStep[] = [];
    let waits: ReturnType<typeof areaWaits> = new Map();
    let reach: ReturnType<typeof stepReach> = new Map();
    const standings = new Map<string, StepStanding>();
    // Closed by declare() and opened one by one, or by finish().
    const closed = new Set<BootArea>();
    // False from declare() to finish().
    let ready = true;
    const meter = createGateMeter();
    let stoppedBy: string | undefined;
    const listeners = new Set<(progress: BootProgress) => void>();
    // Whoever waits for an area or for the whole boot: each looks again at every change until it has its answer.
    const waiting = new Set<() => void>();

    const stateOf = (area: BootArea): BootAreaState => areaState(waits.get(area) ?? new Set(), standings);
    // An open area is one or the other: what is left of its steps once it opened cannot close it.
    const areaNow = (area: BootArea): BootAreaState => (closed.has(area) ? "opening" : stateOf(area) === "degraded" ? "degraded" : "open");

    // A fresh object per snapshot: it goes onto a stream as a frame, and a shared mutable array would let a later
    // transition rewrite an already-yielded frame.
    const progress = (): BootProgress => {
        const faults = bootFaults(plans, waits, standings, byArea);
        return {
            ready,
            startedAt,
            steps: steps.map((step) => ({ ...step })),
            areas: Object.fromEntries(BOOT_AREAS.map((area) => [area, areaNow(area)])),
            ...(faults.length === 0 ? {} : { faults: faults.map((fault) => ({ ...fault, areas: [...fault.areas] })) }),
        };
    };

    const broadcast = (): void => {
        const snapshot = progress();
        for (const listener of listeners) {
            listener(snapshot);
        }
    };

    const open = (areas: readonly BootArea[]): void => {
        for (const area of areas) {
            closed.delete(area);
        }
        if (areas.length > 0 && byArea) {
            logger.info({ ms: Math.round(Date.now() - startedAt), areas: Object.fromEntries(areas.map((area) => [area, areaNow(area)])) }, "boot: areas open");
        }
    };

    // After any change to a step: opens what no longer waits, then tells whoever listens or waits.
    const changed = (): void => {
        if (byArea) {
            open([...closed].filter((area) => stateOf(area) !== "opening"));
        }
        broadcast();
        for (const look of waiting) {
            look();
        }
    };

    // Resolves with the first answer `ask` has, asked now and at every change.
    const once = <T>(ask: () => { readonly answer: T } | undefined): Promise<T> => {
        const now = ask();
        if (now !== undefined) {
            return Promise.resolve(now.answer);
        }
        return new Promise((resolve) => {
            const look = (): void => {
                const then = ask();
                if (then !== undefined) {
                    waiting.delete(look);
                    resolve(then.answer);
                }
            };
            waiting.add(look);
        });
    };

    const isOpen = (area: BootArea | undefined): boolean => (area === undefined ? ready : !closed.has(area));

    // Why an area stays closed for now, or the whole boot where none is named: a step that ran out of time and may not have
    // anything started beside it. Only with `byArea`, since without it the boot waits such a step out.
    const heldBy = (area: BootArea | undefined): string | undefined =>
        byArea
            ? bootFaults(plans, waits, standings, byArea).find(
                  ({ step, areas }) => standings.get(step) === "overdue" && (area === undefined || areas.includes(area)),
              )?.why
            : undefined;

    const entry = (key: string): { readonly shown: BootStep; readonly plan: BootStepPlan } => {
        const at = steps.findIndex((step) => step.key === key);
        const [shown, plan] = [steps[at], plans[at]];
        if (shown === undefined || plan === undefined) {
            // An undeclared step would never show progress to the browser, so this is guarded at runtime, not by
            // review.
            throw new Error(`boot step '${key}' was run without being declared`);
        }
        return { shown, plan };
    };

    const areasOf = (key: string): readonly BootArea[] => BOOT_AREAS.filter((area) => waits.get(area)?.has(key) === true);

    // A step past its deadline, from the moment it is until it is over or given up on.
    const pastDeadline = async ({ shown, plan }: ReturnType<typeof entry>, end: Promise<StepEnd>, stop: AbortController): Promise<StepEnd> => {
        const { key, label, keepsClosed, deadlineMs = 0 } = plan;
        const limit = spokenTime(deadlineMs);
        shown.overdue = true;
        logger.error({ step: key, label, deadlineMs, areas: areasOf(key) }, `boot: “${label}” is still running past its ${limit}`);
        if (!byArea) {
            standings.set(key, "overdue");
            changed();
            const ended = await end;
            logger.warn({ step: key, failed: ended.failed }, `boot: “${label}” ended after its ${limit}`);
            return ended;
        }
        changed();
        stop.abort(new Error(`“${label}” ran out of its ${limit}`));
        const ran = new Error(`did not finish in ${limit} and was stopped`);
        const stopped = await within(end, stopGraceMs, undefined, { unref: true });
        if (stopped !== undefined) {
            return { failed: true, error: stopped.error ?? ran, late: true };
        }
        if (keepsClosed === undefined) {
            logger.error({ step: key, label }, `boot: “${label}” could not be stopped; the boot goes on without it, and its end changes nothing`);
            void end.then(({ failed }) => logger.warn({ step: key, failed }, `boot: “${label}”, which the boot had gone on without, has ended`));
            return { failed: true, error: ran, late: true };
        }
        standings.set(key, "overdue");
        logger.error({ step: key, label, areas: areasOf(key) }, `boot: “${label}” could not be stopped, so what waits for it stays closed: ${keepsClosed}`);
        changed();
        // Nothing it ran was cut short any more than it would have been: what it comes to now is its own.
        const ended = await end;
        logger.warn({ step: key, failed: ended.failed }, `boot: “${label}” has ended, and what waited for it goes on`);
        return ended;
    };

    const timed = async (key: string, run: () => Promise<void>): Promise<StepEnd> => {
        planNow(key);
        const declared = entry(key);
        const { shown, plan } = declared;
        shown.state = "running";
        changed();
        const from = performance.now();
        const stop = new AbortController();
        let over = false;
        // Lifted once the step is over: a watcher it armed runs git for as long as the daemon lives.
        const bounded = byArea ? (): Promise<void> => withCommandBounds(() => (over ? undefined : { signal: stop.signal }), run) : run;
        const end = (async () => bounded())()
            .then((): StepEnd => ({ failed: false }))
            .catch((error: unknown): StepEnd => ({ failed: true, error }))
            .finally(() => {
                over = true;
            });
        let callOff = (): void => undefined;
        const expired = new Promise<void>((resolve) => {
            if (plan.deadlineMs !== undefined) {
                callOff = startStepClock(plan.deadlineMs, resolve);
            }
        });
        const inTime = await Promise.race([end, expired]);
        callOff();
        const ended = inTime ?? (await pastDeadline(declared, end, stop));
        shown.ms = Math.round(meter.stepEnded() - from);
        shown.state = ended.failed ? "failed" : "done";
        delete shown.overdue;
        standings.set(key, ended.late === true ? "timed out" : ended.failed ? "failed" : "well");
        if (shown.ms > SLOW_STEP_MS) {
            logger.info({ step: key, ms: shown.ms }, "boot: slow step");
        }
        changed();
        return ended;
    };

    // A step's plan with the time it is given now, which one that waited for a hang has less of.
    const planNow = (key: string): void => {
        const hung = byArea && [...(reach.get(key) ?? [])].some((name) => standings.get(name) === "timed out");
        if (hung) {
            plans = plans.map((plan) => (plan.key === key ? { ...plan, deadlineMs: Math.min(plan.deadlineMs ?? AFTER_A_HANG_MS, AFTER_A_HANG_MS) } : plan));
        }
    };

    return {
        get byArea() {
            return byArea;
        },
        get converged() {
            return once(() => (ready ? { answer: undefined } : undefined));
        },
        opened: (area) => once(() => (isOpen(area) ? { answer: undefined } : undefined)),
        isOpen,
        admitted: (area) =>
            once(() => {
                const why = isOpen(area) ? undefined : heldBy(area);
                return isOpen(area) || why !== undefined ? { answer: why } : undefined;
            }),
        declare: (declared) => {
            plans = declared;
            steps = declared.map(({ key, label }) => ({ key, label, state: "pending" }));
            standings.clear();
            try {
                reach = stepReach(declared);
                waits = areaWaits(declared);
            } catch (error) {
                byArea = false;
                [reach, waits] = [new Map(), new Map()];
                logger.error({ err: error }, "boot: the areas could not be worked out, so every route waits for the whole boot, as before");
            }
            ready = false;
            for (const area of BOOT_AREAS) {
                closed.add(area);
            }
            meter.closed();
            broadcast();
        },
        step: async (key, run) => {
            const { failed, error, late } = await timed(key, run);
            if (failed && late !== true) {
                // The first, since steps overlap: one that fails after it did not stop the boot.
                stoppedBy ??= entry(key).plan.label;
                throw error;
            }
        },
        tolerate: async (key, run, failed) => {
            const ended = await timed(key, run);
            if (ended.failed) {
                failed(ended.error);
            }
        },
        stoppedBy: () => stoppedBy,
        finish: () => {
            if (ready) {
                return;
            }
            ready = true;
            open([...closed]);
            logger.info({ ms: Date.now() - startedAt, steps: steps.length, ...meter.reading(steps) }, "boot: converged");
            changed();
        },
        progress,
        subscribe: (listener) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
    };
};
