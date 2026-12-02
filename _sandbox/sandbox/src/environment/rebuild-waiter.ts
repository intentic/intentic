import type { Services } from "../composition.js";
import type { RebuildWhenIdle } from "../hosts/idle/rebuild-when-idle.js";

/* THE ONE REBUILD WAITING FOR THIS SANDBOX'S AGENTS TO BE IDLE, SHARED (hosts/idle/rebuild-when-idle.ts).

   The Environment card's routes make it, where what a restart would cut is reachable (environment.routes.ts); a yes the
   owner's guardrails gave to an environment proposal asks the same one (needs/rebuild-unasked.ts), so the card shows
   and cancels either's wait. Kept by the composed daemon it serves, so a daemon holds one and a test's daemon its own. */

// allow(module-state): one entry per composed Services, collected with it; nothing outlives the daemon that made it.
const waiters = new WeakMap<Services, RebuildWhenIdle>();

/** The daemon's rebuild wait, made by `make` the first time it is asked for. */
export const sharedRebuildWaiter = (services: Services, make: () => RebuildWhenIdle): RebuildWhenIdle => {
    const known = waiters.get(services);
    if (known !== undefined) {
        return known;
    }
    const waiter = make();
    waiters.set(services, waiter);
    return waiter;
};

/** The daemon's rebuild wait once its routes have made it; undefined before. */
export const knownRebuildWaiter = (services: Services): RebuildWhenIdle | undefined => waiters.get(services);
