import type { Logger } from "pino";

// Preflight is a few hundred ms plus one throttled fetch; past this it's a defect, not ordinary load.
const SLOW_PREFLIGHT_MS = 5_000;

// Marks each preflight stage, so a slow start names its own culprit instead of hiding in an undated gap.
export interface PreflightClock {
    readonly mark: (stage: string) => void;
    readonly report: (logger: Logger) => void;
}

export const preflightClock = (): PreflightClock => {
    const start = Date.now();
    const stages: Record<string, number> = {};
    return {
        mark: (stage) => {
            stages[stage] = Date.now() - start;
        },
        report: (logger) => {
            const preflightMs = Date.now() - start;
            if (preflightMs >= SLOW_PREFLIGHT_MS) {
                logger.warn(
                    { preflightMs, stages },
                    "turn preflight slow: the stage marks say which step, and a stalled event loop inflates all of them at once",
                );
            }
        },
    };
};
