import type { Logger } from "pino";

// Preflight is a few hundred ms plus one throttled fetch; past this it's a defect, not ordinary load.
const SLOW_PREFLIGHT_MS = 5_000;

// A checkout already cut comes up in about a second and a new one in a few; past this the machine is behind, or a step is.
const SLOW_PLACEMENT_MS = 5_000;

// Marks each stage of a turn's setup, so a slow start names its own culprit instead of hiding in an undated gap.
export interface PreflightClock {
    readonly mark: (stage: string) => void;
    readonly report: (logger: Logger) => void;
}

// Each stage is marked as it ends, in ms since the clock started; reported only past `slowMs`.
const stageClock = (
    slowMs: number,
    said: (tookMs: number, stages: Readonly<Record<string, number>>) => readonly [Readonly<Record<string, unknown>>, string],
): PreflightClock => {
    const start = Date.now();
    const stages: Record<string, number> = {};
    return {
        mark: (stage) => {
            stages[stage] = Date.now() - start;
        },
        report: (logger) => {
            const tookMs = Date.now() - start;
            if (tookMs >= slowMs) {
                logger.warn(...said(tookMs, stages));
            }
        },
    };
};

export const preflightClock = (): PreflightClock =>
    stageClock(SLOW_PREFLIGHT_MS, (preflightMs, stages) => [
        { preflightMs, stages },
        "turn preflight slow: the stage marks say which step, and a stalled event loop inflates all of them at once",
    ]);

/**
 * The same for the workspace set up ahead of the preflight (worktree-placement.ts). It had no timing of its own: a turn
 * that spent 54 seconds getting ready logged 5 of them, and the rest had to be pieced together from its git calls
 * (2026-12-26).
 */
export const placementClock = (conversationId: string): PreflightClock =>
    stageClock(SLOW_PLACEMENT_MS, (placementMs, stages) => [
        { conversationId, placementMs, stages },
        "turn placement slow: its checkout took this long to come up before the turn could be prepared; the stage marks say which step",
    ]);
