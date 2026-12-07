/* WHAT RUNS ONLY WHILE ITS SUBJECT EXISTS (2026-12-07). An idle daemon fires no timer it has nothing for: a loop over
   repos, model servers or unwired hooks starts when the first one appears and stops when the last one goes, told by the
   events that make or remove them, rather than ticking over nothing for the life of the daemon. Here the condition is
   asked again at each event (`whileHolds`); activity.ts beside it is the same for a condition told as it changes. */

/**
 * Runs `task` one call at a time: a call while one runs asks for one more run after it, and every caller in between is
 * answered by that run. For a re-read an event asks for, where a burst of events is one piece of news.
 */
export const oneMoreAfter = (task: () => Promise<void>): (() => Promise<void>) => {
    let running: Promise<void> | undefined;
    let again: Promise<void> | undefined;
    return () => {
        if (running === undefined) {
            running = task().finally(() => {
                running = undefined;
            });
            return running;
        }
        again ??= running
            // allow(silent-catch): the run's failure is answered to its own callers by the promise they hold; the run after it only waits for it to settle.
            .catch(() => undefined)
            .then(() => {
                again = undefined;
                running = task().finally(() => {
                    running = undefined;
                });
                return running;
            });
        return again;
    };
};

export interface WhileHolds {
    // Asks again, for an event that may have changed the answer; a burst of asks is one more after the one running.
    readonly recheck: () => Promise<void>;
    // Stops what runs, and asks no more.
    readonly stop: () => void;
}

/**
 * Runs what `start` starts while `holds` answers true: asked at once, then again at every `recheck`. Started when the
 * answer turns true, stopped (by the stop `start` answered) when it turns false. An answer that fails leaves things as
 * they were, and is told to `failed`.
 */
export const whileHolds = (holds: () => boolean | Promise<boolean>, start: () => () => void, failed?: (error: Error) => void): WhileHolds => {
    let stopRunning: (() => void) | undefined;
    let stopped = false;
    const recheck = oneMoreAfter(async () => {
        let held: boolean;
        try {
            held = await holds();
        } catch (error) {
            failed?.(error instanceof Error ? error : new Error(String(error)));
            return;
        }
        if (stopped) {
            return;
        }
        if (held) {
            stopRunning ??= start();
            return;
        }
        stopRunning?.();
        stopRunning = undefined;
    });
    void recheck();
    return {
        recheck,
        stop: () => {
            stopped = true;
            stopRunning?.();
            stopRunning = undefined;
        },
    };
};
