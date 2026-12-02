// How open needs are checked against the world (docs/architecture/needs.md): one pass at a time, started by a world
// change, by the fallback timer, or by the lifecycle itself, with a need being answered kept out of every pass meanwhile.

// Fallback only (2026-10-20): open needs are rechecked on capability, grant, browser and host changes; this interval
// catches anything those events miss.
const POLL_MS = 45_000;

// What starts a pass besides the lifecycle itself (needs.ts NeedsDeps).
interface PassTriggers {
    // Runtime domains that mean the world moved: check open needs now. Answers the unsubscribe.
    readonly subscribeWorldChanges?: (recheck: () => void) => () => void;
    readonly pollMs?: number;
}

// Runs `pass` one at a time. A call that arrives while a pass runs is not dropped: that pass may have listed the needs, or
// read a need's world, before whatever prompted the call changed it (a card raised after its list, a draft rejected after
// its read), and would leave that need open until the next tick. One more pass follows it instead, shared by every call
// made meanwhile, and each call answers once a pass that began after it has finished. A pass that fails is reported to
// the calls it answers; the one after it runs regardless.
export const onePassAtATime = (pass: () => Promise<void>): (() => Promise<void>) => {
    let running: Promise<void> | undefined;
    let next: Promise<void> | undefined;
    const settled = (): void => {
        running = undefined;
    };
    const again = (): Promise<void> => {
        next = undefined;
        return run();
    };
    const run = (): Promise<void> => {
        if (running === undefined) {
            running = pass().finally(settled);
            return running;
        }
        next ??= running.then(again, again);
        return next;
    };
    return run;
};

// Open-needs passes, one at a time: the boot pass and the fallback timer's ask the world afresh; a pass a world change
// started reads what that change brought (2026-10-20). `watch` starts both triggers and answers their stop, which also
// runs `alsoStop`.
export const openNeedsPasses = (
    deps: PassTriggers,
    pass: (fresh: boolean, heldOut: ReadonlySet<string>) => Promise<void>,
) => {
    let freshDue = true;
    // Needs being answered right now: the store's own change event starts a pass, which must not settle one first and
    // lose who answered it (2026-10-20).
    const heldOut = new Set<string>();
    const checkOpen = onePassAtATime(() => {
        const fresh = freshDue;
        freshDue = false;
        return pass(fresh, heldOut);
    });
    return {
        checkOpen,
        // Runs `work` with need `id` kept out of every pass meanwhile.
        holdOut: async <T>(id: string, work: () => Promise<T>): Promise<T> => {
            heldOut.add(id);
            try {
                return await work();
            } finally {
                heldOut.delete(id);
            }
        },
        watch: (alsoStop: () => void) => {
            const unsubscribeWorld = deps.subscribeWorldChanges?.(() => void checkOpen()) ?? ((): void => undefined);
            // Only the fallback now: events drive rechecks, and this catches whatever none of them announced.
            const timer = setInterval(() => {
                freshDue = true;
                void checkOpen();
            }, deps.pollMs ?? POLL_MS);
            timer.unref();
            return () => {
                clearInterval(timer);
                unsubscribeWorld();
                alsoStop();
            };
        },
    };
};

