import { roomHolds } from "../../agent/run/turn/holds/room-holds.js";
import type { Services } from "../../composition.js";
import type { LoopWatchdog } from "../../system/resources/loop/loop-watchdog.js";
import { type SpentWatches, startFileWatchCheck } from "../../system/resources/limits/file-watch-limit.js";
import type { BootPhase } from "../boot-phase.js";
import { onWorkHoldsChange } from "../../seams/restart/work-holds.js";
import { followNetworkMounts, type NetworkMountsOptions } from "../../netdisk/network-mounts.js";
import { type Activity, activityCell, anyActive } from "../../seams/gates/activity.js";
import { connectedCount, subscribePresence } from "../../system/presence.js";
import { workingNow } from "../working-now.js";

/* WHAT THE DAEMON'S OWN WATCHES RUN FOR (2026-12-07). Three timers watched the daemon from boot to exit whether or not
   anything they guard could happen, 7,920 of the 8,547 wakeups an idle hour cost: the loop watchdog's half-second tick,
   the thread pool's probe and the memory sampler. Each now runs at full rate only while it can matter, by one answer to
   "is anyone being served" (`busy`): work a restart would cut is running (working-now.ts, purpose restart: a turn, a
   background command an agent waits on, a land, a running subagent, a workflow's step, an extension's hold), or an editor is connected (presence.ts, an idle tab
   too: a person who looks back expects an answer at once). It is read again on every conversation's actor event, a
   run's start and end, an extension's hold and every presence change, never on a clock. Beside it, each watch's own:
   - the memory sampler (workload/resource-budget.ts) also while a conversation is held for memory (room-holds.ts), whose
     release reads how long memory has stayed free off the run of readings (roomSince); work held for room inside the
     budget keeps the sampler running by itself;
   - the thread pool's probe (io-pool-probe.ts) also while a network filesystem is mounted (netdisk/network-mounts.ts),
     the one thing that parks the pool for good with nobody working.
   The look at whether the computer has file watches left (system/resources/limits/file-watch-limit.ts) follows `busy` alone.
   A parked subagent and an armed watch are not busy: one waits for memory as held work, which runs the sampler, or for an
   allowance; the other for its own timer. */

interface DaemonActivity {
    readonly busy: Activity;
    // busy, or a conversation held for memory: what the memory budget's sampler runs for.
    readonly sampling: Activity;
    // busy, or a network filesystem mounted: what the thread pool's probe runs for.
    readonly pool: Activity;
    readonly stop: () => void;
}

type DaemonActivityDeps = Pick<Services, "agents" | "conversations" | "events">;

export const startDaemonActivity = (services: DaemonActivityDeps, mounts: NetworkMountsOptions = {}): DaemonActivity => {
    const working = activityCell(workingNow(services, "restart").length > 0);
    const present = activityCell(connectedCount() > 0);
    const roomHeld = activityCell(roomHolds(services).length > 0);
    // An actor's listener only notes (conversation-actors.ts observe), so the look runs once the event's effects have, and
    // a burst of events (a turn settling tells several) is one look.
    let pending = false;
    const look = (): void => {
        pending = false;
        working.set(workingNow(services, "restart").length > 0);
        roomHeld.set(roomHolds(services).length > 0);
    };
    const soon = (): void => {
        if (!pending) {
            pending = true;
            setImmediate(look);
        }
    };
    const busy = anyActive(working, present);
    const network = followNetworkMounts(mounts);
    const stops = [
        services.conversations.observe(soon),
        services.events.subscribe("run.started", soon),
        services.events.subscribe("run.began", soon),
        services.events.subscribe("run.settled", soon),
        onWorkHoldsChange(soon),
        subscribePresence(() => present.set(connectedCount() > 0)),
        // A share an agent mounted or unmounted by hand during the work is read back as the work ends.
        busy.onChange(() => {
            if (!busy.active()) {
                void network.look();
            }
        }),
        network.stop,
    ];
    return {
        busy,
        sampling: anyActive(busy, roomHeld),
        pool: anyActive(busy, network),
        stop: () => {
            for (const stop of stops) {
                stop();
            }
        },
    };
};

// The computer out of file watches, kept in Activity beside the other limits.
const startFileWatches = ({ services, logger }: Pick<BootPhase, "services" | "logger">, busy: Activity): (() => void) => {
    const tell = async ({ limit, allowed, said }: SpentWatches): Promise<void> => {
        logger.warn({ limit, allowed }, "file watches: the computer has none left");
        await services.activity.append({ direction: "system", type: "watches.spent", content: said, extra: { limit, allowed } });
    };
    return startFileWatchCheck({ tell, logger, busy }).stop;
};

/** Hands the daemon's activity to the watches it paces, until the daemon stops: main.ts calls it as the gate opens. */
export const paceDaemonWatches = (
    { role, services, logger, shutdown }: Pick<BootPhase, "role" | "services" | "logger" | "shutdown">,
    watchdog: Pick<LoopWatchdog, "follow">,
): void => {
    const activity = startDaemonActivity(services, { logger });
    shutdown.push(activity.stop);
    watchdog.follow(activity.busy, activity.pool);
    services.resources.follow(activity.sampling);
    if (role.container) {
        shutdown.push(startFileWatches({ services, logger }, activity.busy));
    }
};
