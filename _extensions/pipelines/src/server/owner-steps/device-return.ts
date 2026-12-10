import { stepReachable } from "../main-fixer.js";
import { fixerOf } from "../main-streak.js";
import { waitsOn } from "./owner-steps.js";
import type { Repair } from "../repair.js";

/* A COMPUTER AN OWNER STEP WAITS ON COMES BACK (2026-12-09). From 2026-12-08 21:09 UTC the Windows release smoke failed on
   the self-hosted runner jurek, whose Intentic engine had been uninstalled. Each time, main's fix agent asked jurek through
   its devices tool, was told `"jurek" is not connected right now`, and ended its turn on "Owner step: on jurek, … get
   Intentic's Docker engine running again". A turn that changed nothing waits for the next failure (main-fixer.ts), so when
   jurek came back at 2026-12-09 22:53 UTC nothing told the agent, which would have slept until another push failed.

   Now each owner step is kept with the computers it waits on that were away as its turn ended (owner-steps.ts awayOf:
   those it names, and those that turn found not connected). The backend hears the owner's computers come and go
   (`api.events.onDevices`), and once one has stayed connected for DEVICE_SETTLE_MS, the fix agent whose step waits on it
   is told it is reachable again and the step may now be its own (main-fixer.ts stepReachable). Once per step: a computer
   that drops and comes back, before or after the wake, wakes nobody again until a later turn ends on a step it was away
   for. */

// How long a computer must stay connected before a step waiting on it is taken up: one that drops and redials every few
// seconds (asleep and waking, an agent restarting in a loop) is not back yet, and starts over each time it comes.
const DEVICE_SETTLE_MS = 2 * 60_000;

export interface PresenceWatch {
    // The computers connected now, the whole set, as each `devices` frame says it.
    readonly heard: (connected: readonly string[]) => void;
    readonly dispose: () => void;
}

/** Hears which computers are connected and calls `back` with each one that has stayed connected for `settleMs` since it
 *  came, or since the first frame found it there (one that came back while the backend was down is back all the same).
 *  One that drops before then is forgotten, and starts over when it comes again. */
export const presenceWatch = (back: (device: string) => void, settleMs = DEVICE_SETTLE_MS): PresenceWatch => {
    const clocks = new Map<string, ReturnType<typeof setTimeout>>();
    let connected = new Set<string>();
    return {
        heard: (now) => {
            const next = new Set(now);
            for (const [device, clock] of clocks) {
                if (!next.has(device)) {
                    clearTimeout(clock);
                    clocks.delete(device);
                }
            }
            for (const device of next) {
                if (connected.has(device)) {
                    continue;
                }
                const clock = setTimeout(() => {
                    clocks.delete(device);
                    back(device);
                }, settleMs);
                // The clock must not keep a stopping backend alive; the next activation's first frame starts it again.
                clock.unref?.();
                clocks.set(device, clock);
            }
            connected = next;
        },
        dispose: () => {
            for (const clock of clocks.values()) {
                clearTimeout(clock);
            }
            clocks.clear();
            connected = new Set();
        },
    };
};

/** A computer has stayed connected again: each failing main line whose fix agent's latest turn ended on a step waiting on
 *  it, not yet woken for that step, has its agent told (main-fixer.ts stepReachable decides, under the branch's lock). */
export const deviceReturned = async (repair: Repair, device: string): Promise<void> => {
    const steps = await repair.store.ownerSteps();
    for (const [key, streak] of Object.entries(await repair.store.failures())) {
        const fixer = fixerOf(streak);
        const kept = fixer === undefined ? undefined : steps[fixer];
        if (fixer === undefined || kept === undefined || kept.woke !== undefined || !waitsOn(kept, device)) {
            continue;
        }
        const [repo = "", branch = ""] = key.split("\n");
        await stepReachable(repair, repo, branch, fixer, device);
    }
};
