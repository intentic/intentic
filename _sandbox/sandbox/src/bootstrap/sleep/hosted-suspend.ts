import { globalAgent } from "node:https";
import { exec } from "@intentic/base/git";
import type { Logger } from "pino";
import { restartListenerProcesses } from "../../extensions/extension-processes.js";
import { setSleepBootFacts } from "../../extensions/runtime/extension-sleep.js";
import { sayMachineWoke } from "../../seams/sleep/machine-woke.js";
import { markAsleep } from "../../system/boot/restarts/boot-marker.js";
import type { HostedSleep } from "../../system/sleep/hosted-sleep.js";
import { platformSleepAsk, type SleepAsk, sleepBySuspend } from "../../system/sleep/suspend.js";
import type { BootPhase } from "../boot-phase.js";
import type { TunnelDoor } from "../netd-door.js";

/* WHAT A SLEEP BY SUSPEND DOES TO THE REST OF THE DAEMON (2026-12-24). system/sleep/suspend.ts asks for it and notices the
 * resume; this puts the daemon in order around it, and stands in for the boot that a stop's wake would have had:
 * - before: the exit marker says a sleep and the disks are flushed, since the provider may drop the memory and boot the
 *   disk; the tunnel is let go, so the edge knows at once that nobody answers here and wakes the machine on a visit.
 * - after, the tunnel first, since a person is likely waiting on it. Then whatever keeps wall-clock time looks again, the
 *   platform and the organisation are asked for news, the alarm is retracted, and what extensions run starts over: each
 *   was told of the sleep, and holds sockets that died in it. */

const FLUSH_MS = 10_000;

// A process is carried through sleeps this long after its boot, then sleeps by a plain stop: Fly resets the root disk only
// at a boot, and whatever a boot sweeps or a long life leaks would otherwise wait for the next update.
export const CARRIED_FOR_MS = 7 * 24 * 60 * 60_000;

const flushDisks = async (logger: Pick<Logger, "warn">): Promise<void> => {
    try {
        await exec("sync", [], { timeout: FLUSH_MS });
    } catch (error) {
        logger.warn({ err: error }, "hosted sleep: the disks could not be flushed before the suspend");
    }
};

export interface HostedSuspendDeps {
    readonly phase: Pick<BootPhase, "config" | "logger" | "services">;
    readonly tunnel: TunnelDoor;
    readonly alarm: Pick<HostedSleep, "resumed" | "afterSleep" | "bootFacts">;
    // The sleep itself, and the disks' flush; a test hands its own.
    readonly ask?: SleepAsk;
    readonly sleep?: (ask: SleepAsk) => Promise<boolean>;
    readonly flush?: () => Promise<void>;
}

const carryOn = ({ phase: { config, logger, services }, alarm }: HostedSuspendDeps): void => {
    // Kept-alive connections to the platform died in the sleep: the next call opens its own rather than wait on one.
    globalAgent.destroy();
    void alarm.resumed();
    setSleepBootFacts({ afterSleep: alarm.afterSleep(), requestWake: false }, alarm.bootFacts);
    sayMachineWoke(logger);
    services.announcer.nudge();
    if (config.platform.url !== "" && config.connectToken !== "") {
        services.orgPolicy.refresh().catch((error: Error) => logger.warn({ err: error }, "hosted sleep: the organisation policy could not be read on waking"));
    }
    services.extensionBackend.respawn().catch((error: Error) => logger.warn({ err: error }, "hosted sleep: the extension backends could not be started over"));
    void restartListenerProcesses(services);
};

/** The sleep idle-stop tries before a stop: true once the machine slept and this process carried on, false to stop. */
export const hostedSuspend = (deps: HostedSuspendDeps): (() => Promise<boolean>) => {
    const { config, logger } = deps.phase;
    const { ask = platformSleepAsk(config), sleep = (question) => sleepBySuspend(question, logger), flush = () => flushDisks(logger) } = deps;
    const bootedAt = Date.now();
    return async () => {
        if (Date.now() - bootedAt >= CARRIED_FOR_MS) {
            return false;
        }
        const markAwake = markAsleep("idle-stop: nobody connected and nothing running, so the machine was suspended; its memory was not kept");
        deps.tunnel.drop();
        await flush();
        const carriedOn = await sleep(ask);
        if (carriedOn) {
            deps.tunnel.dial();
            carryOn(deps);
        }
        markAwake();
        return carriedOn;
    };
};
