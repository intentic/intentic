import { unlessAborted } from "@intentic/base/async";
import type { RunnerHub } from "../runner-peer.js";

/* A RUNNER WHOSE UPDATE IS UNDER WAY TAKES NO NEW WORK (2026-12-15). The update chore (system/updates/runner-updates.ts)
   asks for a runner's update once two looks ten minutes apart found nothing of this sandbox running there, and the
   machine then spends minutes pulling the image before it restarts the container. Nothing kept work off the runner in
   those minutes: on 2026-12-14 omen's update was asked at 16:19:33, sub-owl's turn was sent there at 16:21:03, and the
   container restarted under it at 16:23:35, the turn lost. So from the moment the update is asked until the runner is
   back on a new socket (or the update ends without restarting it), the runner is draining: placement reads it as away
   (fleet-advice.ts readRunners), and a turn named onto it waits for it rather than starting into the restart
   (runner-dispatch.ts). Kept for the daemon's life only: a restart here forgets an update in flight, which then reads as
   the runner dropping, as it did before. */

// The longest a runner is held as draining, whatever its update does: a relayed update that never answers must not keep
// the runner from work for good.
const DRAIN_CEILING_MS = 30 * 60_000;

interface Drain {
    readonly done: Promise<void>;
    readonly end: () => void;
}

const DRAINING = new Map<string, Drain>();

/** Whether the runner's update is under way, so no new work should start there. */
export const runnerDraining = (runnerId: string): boolean => DRAINING.has(runnerId);

/**
 * Marks the runner as draining until the returned release runs (at most DRAIN_CEILING_MS). A second mark while one
 * holds shares it, and its release ends it too: one update at a time is asked of a runner.
 */
export const drainRunner = (runnerId: string): (() => void) => {
    const held = DRAINING.get(runnerId);
    if (held !== undefined) {
        return held.end;
    }
    const { promise: done, resolve } = Promise.withResolvers<void>();
    const drain: Drain = {
        done,
        end: () => {
            clearTimeout(ceiling);
            if (DRAINING.get(runnerId) === drain) {
                DRAINING.delete(runnerId);
            }
            resolve();
        },
    };
    const ceiling = setTimeout(drain.end, DRAIN_CEILING_MS);
    ceiling.unref?.();
    DRAINING.set(runnerId, drain);
    return drain.end;
};

/** What an update of a runner is held by, the chore's and a person's alike (system/updates/runner-updates.ts): the drain,
 *  and word of it dialling back on a socket other than the one it holds as the update is asked. */
export const runnerHoldOf = (runnerHub: Pick<RunnerHub, "client" | "reconnected">) => ({
    drain: drainRunner,
    watchRestart: (runnerId: string): ((timeoutMs: number) => Promise<boolean>) => {
        const before = runnerHub.client(runnerId);
        return async (timeoutMs) => (await runnerHub.reconnected(runnerId, before, timeoutMs)) !== undefined;
    },
});

/** Resolves once the runner is no longer draining (at once when it is not), or when `signal` aborts. */
export const drainEnded = async (runnerId: string, signal?: AbortSignal): Promise<void> => {
    const drain = DRAINING.get(runnerId);
    if (drain !== undefined) {
        await unlessAborted(drain.done, signal, undefined);
    }
};

export const resetRunnerDrainsForTest = (): void => {
    // A Map's iteration holds while its entries are deleted under it.
    for (const drain of DRAINING.values()) {
        drain.end();
    }
};
