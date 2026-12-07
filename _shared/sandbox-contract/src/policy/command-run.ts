import type { CommandRun } from "../schemas/ci.js";
import { sleep } from "@intentic/base/async";

// The heading over a settled run, shown both on the workspace card and in a phone notification, so the two must agree
// on wording. `subject` is what ran, in the clicked button's own words ("Checks", "Push", "Publish").
export interface FollowRunOptions<R extends CommandRun> {
    // The wait between "is it done yet" questions, without `changed`; with it, only the wait before retrying a failed read.
    readonly intervalMs: number;
    // Resolves when the run may have moved (the daemon's push naming it, or a reconnect), or once the signal it is handed
    // aborts. Given, a running run is read again on that word instead of on a timer.
    readonly changed?: ((signal: AbortSignal) => Promise<void>) | undefined;
    // Stop following, not stop the run: resolves undefined rather than throwing.
    readonly signal?: AbortSignal | undefined;
    // Every state read, settled or not, for a surface that draws progress.
    readonly onState?: ((run: R) => void) | undefined;
    // A poll that failed, not a run that failed: the run is still going, and following continues. Required, since a
    // loop that retries a failing read forever with nobody told looks exactly like a run that is still going.
    readonly onError: (cause: unknown) => void;
}

// Follows a run to its verdict: reads state until it is no longer running. The one shared loop, so a dropped poll isn't
// handled differently by every caller; reads once immediately, so an already-settled run returns without a wait. With
// `changed`, a running run is read again when the daemon says it moved; a failed read is still retried after `intervalMs`.
export const followCommandRun = async <R extends CommandRun>(read: () => Promise<R>, options: FollowRunOptions<R>): Promise<R | undefined> => {
    const { intervalMs, signal, onState, onError, changed } = options;
    // allow(product-polling): with `changed` it waits on the daemon's word and sleeps only to retry a failed read; without it, a caller with no push to wait on
    for (;;) {
        if (signal?.aborted === true) {
            return undefined;
        }
        // Armed before the read, so a move landing while the read is out is not missed; dropped with this step.
        const step = new AbortController();
        const stop = (): void => step.abort();
        signal?.addEventListener("abort", stop, { once: true });
        const moved = changed?.(step.signal);
        try {
            // Only the read is a poll that may fail and be retried; a throw from `onState` is the caller's own bug.
            let run: R | undefined;
            try {
                run = await read();
            } catch (cause) {
                onError(cause);
            }
            if (run !== undefined) {
                onState?.(run);
                if (run.status !== "running") {
                    return run;
                }
            }
            await (run !== undefined && moved !== undefined ? moved : sleep(intervalMs, { signal }));
        } finally {
            signal?.removeEventListener("abort", stop);
            step.abort();
        }
    }
};

export const commandRunOutcome = (run: Pick<CommandRun, "status" | "timedOut">, subject: string): string => {
    if (run.timedOut === true) {
        return `${subject} timed out`;
    }
    switch (run.status) {
        case "error":
            return `${subject} couldn't run`;
        case "cancelled":
            return `${subject} stopped`;
        case "failed":
            return `${subject} failed`;
        case "passed":
            return `${subject} passed`;
        default:
            // idle reaches a card only when the command was cleared between click and request; it says so.
            return `${subject} didn't run`;
    }
};
