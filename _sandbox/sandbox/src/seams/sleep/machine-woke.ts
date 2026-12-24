import type { Logger } from "pino";

// THE MACHINE SLEPT AND WOKE UNDER THIS PROCESS: a host that suspended (heard by the loop watchdog,
// system/resources/loop/loop-watchdog.ts), or a hosted machine the platform suspended and resumed (2026-12-24,
// system/sleep/suspend.ts). Node's timers run on the monotonic clock, which stood still through the sleep, so a timer due
// during it fires late by the whole of it. What keeps a wall-clock schedule hears the wake here and looks again, instead
// of a backstop timer.

// allow(module-state): the listeners of this process's own schedules, each taken back out by its owner's stop
const listeners = new Set<() => void>();

/** Hears the machine waking, the moment it is noticed; returns the unsubscribe. */
export const onMachineWoke = (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
};

/** Tells every listener the machine has woken. One wake may be told twice, by whoever noticed it: a listener only looks again. */
export const sayMachineWoke = (logger: Pick<Logger, "warn">): void => {
    for (const listener of listeners) {
        try {
            listener();
        } catch (error) {
            logger.warn({ err: error }, "a listener for the machine waking threw; the others still heard it");
        }
    }
};
