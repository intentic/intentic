import { unlessAborted, whenAborted } from "@intentic/base/async";

// How long a stopped turn's runtime gets to wind down on its own before the turn stops waiting on it. A runtime is told
// of a stop through its signal, and most end within a second; one wedged on a read that never answers (a server the
// kernel killed, an event stream retrying for ever) would otherwise hold the conversation "Stopping…" for good, and with
// it every queued message and the archive that waits for the turn to end.
export const STOP_GRACE_MS = 15_000;

// How long a press that waits on a stop already under way (archiving a card that reads "Stopping…") gives it: the grace,
// and as long again for the turn to settle once its runtime is walked away from. Short of the editor's own 45s deadline
// on a call (sandboxAuthFetch DEADLINE_MS), so the press is answered rather than timed out.
export const STOP_WAIT_MS = 2 * STOP_GRACE_MS;

// What a read answers once the grace is over, in place of the frame it was waiting for.
const ABANDONED: unique symbol = Symbol("abandoned");

// A runtime's frames, ended a grace period after `signal` aborts if the runtime has not ended them itself. The abandoned
// stream is asked to return without being awaited, since a wedged one may never answer that either; `abandoned` hears
// of it once, for the log.
export async function* endedAfterStop<T>(
    frames: AsyncIterable<T>,
    signal: AbortSignal | undefined,
    abandoned: () => void,
    graceMs: number = STOP_GRACE_MS,
): AsyncGenerator<T> {
    const iterator = frames[Symbol.asyncIterator]();
    // Aborts once the grace after a stop runs out. Each read waits on this signal rather than on a promise of the grace:
    // one promise raced by every read of a turn that is never stopped keeps every frame it raced until the turn ends.
    const graceOver = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = whenAborted(signal, () => {
        timer = setTimeout(() => graceOver.abort(), graceMs);
        timer.unref?.();
    });
    let finished = false;
    try {
        for (;;) {
            const next = iterator.next();
            const result = await unlessAborted(next, graceOver.signal, ABANDONED);
            if (result === ABANDONED) {
                // allow(silent-catch): the read lost to the grace; the stream is being walked away from
                next.catch(() => {});
                // allow(silent-catch): a wedged stream may refuse to return as well; nothing is waiting on it
                void iterator.return?.()?.catch(() => {});
                finished = true;
                abandoned();
                return;
            }
            if (result.done === true) {
                finished = true;
                return;
            }
            yield result.value;
        }
    } finally {
        clearTimeout(timer);
        unsubscribe();
        // The consumer left early (its own return or throw): pass that on, as a for-await would.
        if (!finished) {
            await iterator.return?.();
        }
    }
}

// One step of a turn's setup, waited out whole and then ended there if the turn was stopped meanwhile: a stop lands
// between steps, never inside one that is writing to a checkout, and only once the checkout its close reads exists.
export const unlessStopped = async <T>(signal: AbortSignal | undefined, step: Promise<T>): Promise<T> => {
    const done = await step;
    signal?.throwIfAborted();
    return done;
};

// Ends a stopped turn before its runtime starts, so nothing of it reaches the provider; what the plan leased for the
// loop that will now never run goes back with it.
export const dropIfStopped = (plan: { readonly release?: () => void }, signal: AbortSignal | undefined): void => {
    if (signal?.aborted === true) {
        plan.release?.();
        signal.throwIfAborted();
    }
};
