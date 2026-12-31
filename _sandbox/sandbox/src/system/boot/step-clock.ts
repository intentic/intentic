import { startPeriodic } from "@intentic/base/async";

// A deadline that a stalled daemon does not run out. The time a step may take is counted in ticks of this process's own
// loop: a machine short of memory can hold the whole daemon still for minutes, and one long timer would then expire the
// moment the loop turned again, on a step that never had the time.
const TICKS = 20;

/** Calls `expired` once `ms` have passed in which this process was running; answers how to call it off. */
export const startStepClock = (ms: number, expired: () => void): (() => void) => {
    let left = TICKS;
    const ticking = startPeriodic({
        everyMs: ms / TICKS,
        run: () => {
            left -= 1;
            if (left === 0) {
                ticking.dispose();
                expired();
            }
        },
    });
    return () => ticking.dispose();
};
