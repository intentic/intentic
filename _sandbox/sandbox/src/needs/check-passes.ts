// How open needs are checked against the world (docs/architecture/needs.md): one pass at a time, started by a world
// change, by the fallback timer, or by the lifecycle itself, with a need being answered kept out of every pass meanwhile.

// Fallback only (2026-10-20): open needs are rechecked on capability, grant, browser and host changes; this interval
// catches anything those events miss, and runs only while a pass has left some need open (2026-12-07), so a sandbox
// with nothing asked wakes for nothing.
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
// started reads what that change brought (2026-10-20). `pass` answers whether it left any need open, and the fallback
// timer runs only while one is: raising a need starts a pass, which arms it, and the pass that finds none left stops it.
// `watch` starts both triggers and answers their stop, which also runs `alsoStop`.
export const openNeedsPasses = (
    deps: PassTriggers,
    pass: (fresh: boolean, heldOut: ReadonlySet<string>) => Promise<boolean>,
) => {
    let freshDue = true;
    // Needs being answered right now: the store's own change event starts a pass, which must not settle one first and
    // lose who answered it (2026-10-20).
    const heldOut = new Set<string>();
    let watching = false;
    // Whether the last pass that finished left a need open.
    let open = false;
    let fallback: ReturnType<typeof setInterval> | undefined;
    const fallbackPass = (): void => {
        freshDue = true;
        void checkOpen();
    };
    const keepChecking = (): void => {
        if (watching && open) {
            // allow(product-polling): a need can be met by what no event announces (a browser's sites, a tool installed by hand); runs only while one is open
            fallback ??= setInterval(fallbackPass, deps.pollMs ?? POLL_MS);
            fallback.unref();
        } else if (fallback !== undefined) {
            clearInterval(fallback);
            fallback = undefined;
        }
    };
    const checkOpen = onePassAtATime(async () => {
        const fresh = freshDue;
        freshDue = false;
        open = await pass(fresh, heldOut);
        keepChecking();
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
            watching = true;
            keepChecking();
            return () => {
                watching = false;
                keepChecking();
                unsubscribeWorld();
                alsoStop();
            };
        },
    };
};

