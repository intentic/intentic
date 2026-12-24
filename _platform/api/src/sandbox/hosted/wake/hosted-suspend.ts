import type { HostedSleepAnswer } from "@intentic/api-contract";
import type { HostedMachine, PrismaClient } from "@intentic/prisma";
import { sha256Hex } from "@intentic/sandbox-contract/tunnel-ids";
import { Hono } from "hono";
import type { Logger } from "pino";
import type { Config } from "../../../config.js";
import { ingressServer } from "../../../ingress.js";
import { FlyError, suspendMachine } from "../fly/fly.js";
import { hostedEnabled } from "../hosted.js";
import { withHostedAppLock } from "../hosted-app-lock.js";
import { HOSTED_WAKE_BOOT_MS } from "./hosted-wake-alarm.js";

/* SLEEPING BY SUSPEND (2026-12-24), off unless `hosted.suspendMaxMemoryMb` is set. A stopped machine's wake is a cold boot
 * of some twenty seconds; Fly can keep an idle machine's memory instead and resume it in place. The daemon decides that it
 * is idle and saves its alarm as before (hosted-wake-alarm.ts), then asks here instead of exiting. The platform makes the
 * call to Fly, not the machine: it knows the shape, holds the app's lock against a wake or a change racing the sleep, and
 * turning the setting off returns every machine to a plain stop at its next sleep with nothing deployed to it.
 *
 * Suspend is a faster stop and never more (https://docs.fly.io/reference/suspend-resume). Fly may drop the snapshot at any
 * time, and the next start then boots cold off the same disk, so nothing here or in the daemon relies on it. A stop or a
 * config change drops it too, so a restart, an update, a rebuild, a move and the trash all boot as they always did.
 * Whatever makes a suspend unwise or impossible is answered `stop`, and the daemon stops. A wake asked for meanwhile is
 * answered `woken` even with the setting off, and the daemon carries on. */

// How long the ask waits for whoever holds the app's lock: a sweep keeps it for moments, a wake or a change longer.
const LOCK_WAIT_MS = 5_000;
// A wake this recent is one the sleeping daemon has not heard of: it is quiet for a minute at least before it asks, and a
// daemon that resumed without noticing asks again within seconds.
const WOKEN_WITHIN_MS = 2 * 60_000;

interface Sleeper {
    readonly personSeenAt: Date | null;
    readonly requestWakeAt: Date | null;
    readonly scheduledWakeRetryAt: Date | null;
    readonly hosted: HostedMachine | null;
}

/** Whether somebody asked this sandbox awake since its daemon saved its alarm: a person, a request at a wake door, or the
 * alarm itself, the last two of which that save had cleared. */
const wokenLately = (sleeper: Sleeper, now: number): boolean => {
    const within = (at: Date | null, ms: number): boolean => at !== null && now - at.getTime() < ms;
    return (
        within(sleeper.hosted?.wokeAt ?? null, WOKEN_WITHIN_MS) ||
        within(sleeper.personSeenAt, WOKEN_WITHIN_MS) ||
        within(sleeper.requestWakeAt, HOSTED_WAKE_BOOT_MS) ||
        (sleeper.scheduledWakeRetryAt !== null && sleeper.scheduledWakeRetryAt.getTime() > now)
    );
};

/** Why this machine is stopped rather than suspended, or undefined when it may be suspended. */
const stopReason = (config: Config, hosted: HostedMachine): string | undefined => {
    if (!hostedEnabled(config) || hosted.memoryMb > config.hosted.suspendMaxMemoryMb) {
        return `its size is not one this platform suspends`;
    }
    // An image still on trial is judged by a boot (gate/state-gate.ts), which a resume is not.
    if ((hosted.unprovenImage ?? null) !== null || hosted.probationSince !== null) {
        return `its image is still on trial`;
    }
    return hosted.buildingId !== null || hosted.migratingId !== null || hosted.strandedAt !== null ? `it is being changed` : undefined;
};

// What the row alone settles: an answer, or the machine that may be suspended. A wake comes before every reason to stop: the
// daemon let its tunnel go before asking, so a visit since then found nobody and asked for a wake, and the start that wake
// got did nothing to a machine still running. Stopped now, it would leave that visitor waiting.
const settledBy = (config: Config, sleeper: Sleeper | null): "woken" | "stop" | HostedMachine => {
    if (sleeper === null || sleeper.hosted === null) {
        return `stop`;
    }
    if (wokenLately(sleeper, Date.now())) {
        return `woken`;
    }
    return stopReason(config, sleeper.hosted) === undefined ? sleeper.hosted : `stop`;
};

export const hostedSuspendRoutes = ({ prisma, config, logger }: { readonly prisma: PrismaClient; readonly config: Config; readonly logger: Logger }) => {
    const app = new Hono<{ Variables: { logger: Logger } }>();

    // Under the app's lock, and on the row as it reads there: a wake that won the lock is seen, never suspended under.
    const suspend = async (asked: Sleeper, read: () => Promise<Sleeper | null>): Promise<HostedSleepAnswer["sleep"]> => {
        const early = settledBy(config, asked);
        if (typeof early === `string`) {
            return early;
        }
        const slept = await withHostedAppLock(config, early.appName, { withinMs: LOCK_WAIT_MS }, async (): Promise<HostedSleepAnswer["sleep"]> => {
            const settled = settledBy(config, await read());
            if (typeof settled === `string`) {
                return settled;
            }
            await suspendMachine(config.hosted.flyApiToken, settled.appName, settled.machineId);
            logger.info({ app: settled.appName, sandboxId: settled.sandboxId }, `hosted sleep: the idle machine is suspended`);
            return `suspending`;
        });
        if (slept !== undefined) {
            return slept;
        }
        // Held by somebody else throughout: a wake, which carries on, or a change, which a stop suits.
        const holder = settledBy(config, await read());
        return typeof holder === `string` ? holder : `stop`;
    };

    ingressServer(app)(`hostedSleep`, async (_c, kit) => {
        if (kit.connectToken === undefined) {
            return kit.refuse(400, `missing token`);
        }
        const body = await kit.body();
        if (body === undefined) {
            return kit.refuse(400, `expected { ask: "suspend" } or { ask: "woken" }`);
        }
        const where = { tokenDigest: sha256Hex(kit.connectToken), removedAt: null, hosted: { isNot: null } } as const;
        const read = () => prisma.sandbox.findFirst({ where, include: { hosted: true } });
        const sandbox = await read();
        if (sandbox === null || sandbox.hosted === null) {
            return kit.refuse(404, `unknown hosted sandbox`);
        }
        if (body.ask === `woken`) {
            return kit.answer({ ok: true, sleep: wokenLately(sandbox, Date.now()) ? `woken` : `suspending` });
        }
        // A refusal is a plain stop: the daemon asking is idle, and a machine left running bills. No answer at all may still
        // freeze it, so the daemon waits that out, and stops by itself if it never comes (sandbox system/sleep/suspend.ts).
        const { appName } = sandbox.hosted;
        const sleep = await suspend(sandbox, read).catch((error: Error) => {
            const unanswered = error instanceof FlyError && error.status === undefined;
            logger.warn(
                { err: error, app: appName, sandboxId: sandbox.id },
                unanswered ? `hosted sleep: the provider did not say whether it suspends the machine` : `hosted sleep: the machine could not be suspended; it stops instead`,
            );
            return unanswered ? (`suspending` as const) : (`stop` as const);
        });
        return kit.answer({ ok: true, sleep });
    });
    return app;
};
