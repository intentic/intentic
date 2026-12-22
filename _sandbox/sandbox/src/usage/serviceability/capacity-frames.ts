import type { SystemEvent } from "@intentic/sandbox-contract/events/system-events";
import type { Services } from "../../composition.js";
import { opt } from "../../opt.js";
import { onlyClockMoved } from "../drift/continuity.js";
import { capacitySnapshot, onCapacity } from "./capacity-feed.js";
import { nudgeCapacity } from "./capacity-watch.js";
import type { ServiceabilityDeps } from "./serviceability.js";

// Each provider's capacity as the daemon judges it again (capacity-watch.ts), for one /events connection that asked for
// it: every provider's as it stands when the connection opens, then each again as it moves. Nudging each provider arms
// its timer at the instant the clock alone changes it. Apart from system.routes.ts, which frames it per reader like the
// rest; returns the release.
export const subscribeCapacityFrames = (
    deps: ServiceabilityDeps & Pick<Services, "logger">,
    send: (event: SystemEvent) => void,
    open: () => boolean,
): (() => void) => {
    const release = onCapacity((capacity) => send({ kind: "capacity", capacity }));
    capacitySnapshot(deps)
        .then((snapshot) => {
            if (!open()) {
                return;
            }
            for (const capacity of snapshot.providers) {
                send({ kind: "capacity", capacity });
                nudgeCapacity(capacity.provider);
            }
        })
        .catch((error: unknown) => deps.logger.warn({ err: error }, "events: the capacity could not be judged for a new connection; its next change sends it"));
    return release;
};

// Each account's plan limits as they are read, for one /events connection. A window that takes capacity draws each
// reading, its age included, from the provider's capacity, which every reading sends again (capacity-watch.ts): one that
// only repeats the last at a later time says nothing more there (2026-12-22). Returns the release.
export const subscribeUsageFrames = (deps: Pick<Services, "headroom">, send: (event: SystemEvent) => void, takesCapacity: boolean): (() => void) =>
    deps.headroom.onChange((provider, account, usage, replaced) => {
        if (!takesCapacity || usage === undefined || !onlyClockMoved(replaced, usage)) {
            send({ kind: "accountUsage", provider, account, ...opt("usage", usage) });
        }
    });
