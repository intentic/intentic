import type { Prisma, PrismaClient } from "@intentic/prisma";
import { sha256Hex } from "@intentic/sandbox-contract/tunnel-ids";
import type { IngressBody } from "@intentic/api-contract";
import { ORPCError } from "@orpc/server";
import { Hono } from "hono";
import type { Logger } from "pino";
import type { Config } from "../../../config.js";
import { ingressServer } from "../../../ingress.js";
import { JOB_HOSTED_WAKE, runExclusive } from "../../../jobs-lock.js";
import { hostedEnabled } from "../hosted.js";
import { type HostedWakeContext, wakeHostedSandbox } from "./hosted-wake.js";

// How far ahead of its deadline a machine is started: the daemon holds a promise due sooner than its lead and five
// minutes rather than sleep (sandbox system/sleep/idle-stop.ts, NOT_WORTH_SLEEPING_MS).
export const HOSTED_WAKE_LEAD_MS = 2 * 60_000;
// The first retry after a start that failed; later ones back off with how overdue the deadline is, up to the ceiling.
export const HOSTED_WAKE_RETRY_MS = 60_000;
const HOSTED_WAKE_RETRY_CEILING_MS = 30 * 60_000;
// How long a started machine has to boot and retract its alarm before the sweep starts it again.
export const HOSTED_WAKE_BOOT_MS = 10 * 60_000;
// Overdue this long, a promise is left to the scheduler's catch-up at the next start rather than retried any more.
export const HOSTED_WAKE_GIVE_UP_MS = 24 * 3_600_000;
// Refusals no retry answers: a suspended owner, spent hours (they come back on the 1st), a machine that is gone.
export const FINAL_REFUSALS: ReadonlySet<string> = new Set(["FORBIDDEN", "PAYMENT_REQUIRED", "NOT_FOUND"]);

const retryableAt = (now: Date) => ({ OR: [{ scheduledWakeRetryAt: null }, { scheduledWakeRetryAt: { lte: now } }] });

const retryDelay = (deadline: Date, now: Date): number =>
    Math.min(HOSTED_WAKE_RETRY_CEILING_MS, Math.max(HOSTED_WAKE_RETRY_MS, now.getTime() - deadline.getTime()));

// What one alarm writes. Any word from the daemon ends a request wake's boot, so the next request at a door may start it
// again; a person's last moment there is never later than now whatever the daemon's clock says; and (2026-11-27) the
// doors it sleeps with replace the stored ones, while a daemon that names none leaves them standing.
const alarmUpdate = (body: IngressBody<"wakeAlarm">, now: number): Prisma.SandboxUpdateManyMutationInput => {
    const data: Prisma.SandboxUpdateManyMutationInput = { scheduledWakeAt: body.at === null ? null : new Date(body.at), scheduledWakeRetryAt: null, requestWakeAt: null };
    if (body.personAt !== undefined && body.personAt > 0) {
        data.personSeenAt = new Date(Math.min(body.personAt, now));
    }
    if (body.doors !== undefined) {
        data.wakeDoors = body.doors;
    }
    return data;
};

export const hostedWakeAlarmRoutes = ({ prisma, config }: { readonly prisma: PrismaClient; readonly config: Config }) => {
    const app = new Hono<{ Variables: { logger: Logger } }>();
    ingressServer(app)("wakeAlarm", async (_c, kit) => {
        if (kit.connectToken === undefined) {
            return kit.refuse(400, "missing token");
        }
        const body = await kit.body();
        if (body === undefined) {
            return kit.refuse(400, "expected an alarm instant or null");
        }
        if (body.at !== null && !hostedEnabled(config)) {
            return kit.refuse(503, "hosted wakes are unavailable");
        }
        const where = { tokenDigest: sha256Hex(kit.connectToken), removedAt: null, hosted: { isNot: null } } as const;
        const before = await prisma.sandbox.findFirst({ where, select: { id: true, requestWakeAt: true } });
        const stored = before === null ? { count: 0 } : await prisma.sandbox.updateMany({ where, data: alarmUpdate(body, Date.now()) });
        if (before === null || stored.count === 0) {
            return kit.refuse(404, "unknown hosted sandbox");
        }
        // (2026-11-27) Any word from the daemon ends what it let the platform hold while it slept: an alarm is written
        // awake, before the stop that hands holds over (sleep-watch.ts).
        await prisma.sleepWatch.deleteMany({ where: { sandboxId: before.id } });
        // The first word of a boot a request at a door started: what lets that boot sleep again after a short grace.
        const requestWake = before.requestWakeAt !== null && Date.now() - before.requestWakeAt.getTime() < HOSTED_WAKE_BOOT_MS;
        return kit.answer(requestWake ? { ok: true, requestWake } : { ok: true });
    });
    return app;
};

// The alarms a pass at `now` may try: due within the lead, and past the retry a failed or booting start set.
const dueAlarms = (now: Date): Prisma.SandboxWhereInput => ({
    removedAt: null,
    hosted: { isNot: null },
    scheduledWakeAt: { lte: new Date(now.getTime() + HOSTED_WAKE_LEAD_MS) },
    ...retryableAt(now),
});

// The database is the clock's durable owner: a platform restart loses no alarm. Claim each attempt before its wake,
// leave the alarm until the ready daemon retracts it, and retry a failed start with backoff without replaying turns.
// Alarms never tried go first, so a row that keeps failing cannot hold the rest behind it.
export const runHostedWakeAlarms = async (
    context: HostedWakeContext,
    now = new Date(),
    wake: typeof wakeHostedSandbox = wakeHostedSandbox,
): Promise<void> => {
    const sandboxes = await context.prisma.sandbox.findMany({
        where: dueAlarms(now),
        include: { hosted: true, owner: { select: { email: true } } },
        orderBy: [{ scheduledWakeRetryAt: { sort: "asc", nulls: "first" } }, { scheduledWakeAt: "asc" }],
        take: 64,
    });
    for (const sandbox of sandboxes) {
        const deadline = sandbox.scheduledWakeAt;
        if (sandbox.hosted === null || deadline === null) {
            continue;
        }
        // Only while the alarm is the one this pass read: a retraction or a new deadline since wins.
        const unchanged = { id: sandbox.id, removedAt: null, hosted: { isNot: null }, scheduledWakeAt: deadline };
        const drop = async (why: string, error?: Error): Promise<void> => {
            await context.prisma.sandbox.updateMany({ where: unchanged, data: { scheduledWakeAt: null, scheduledWakeRetryAt: null } });
            context.logger.info({ err: error, sandboxId: sandbox.id, at: deadline }, `hosted alarm: ${why}; left to the next start's catch-up`);
        };
        try {
            if (now.getTime() - deadline.getTime() > HOSTED_WAKE_GIVE_UP_MS) {
                await drop("a day overdue");
                continue;
            }
            const claimed = await context.prisma.sandbox.updateMany({
                where: { ...unchanged, ...retryableAt(now) },
                data: { scheduledWakeRetryAt: new Date(now.getTime() + retryDelay(deadline, now)) },
            });
            if (claimed.count === 0) {
                continue;
            }
            await wake(context, { ...sandbox, hosted: sandbox.hosted }, "alarm");
            // Started: its daemon retracts the alarm once its schedulers run, and a boot takes longer than a retry.
            await context.prisma.sandbox.updateMany({ where: unchanged, data: { scheduledWakeRetryAt: new Date(now.getTime() + HOSTED_WAKE_BOOT_MS) } });
        } catch (error) {
            if (error instanceof ORPCError && FINAL_REFUSALS.has(error.code)) {
                await drop("the wake was refused", error).catch((dropError: Error) =>
                    context.logger.warn({ err: dropError, sandboxId: sandbox.id }, "hosted alarm: a refused alarm could not be dropped"),
                );
                continue;
            }
            context.logger.warn({ err: error, sandboxId: sandbox.id }, "hosted alarm: wake did not complete; retained for retry");
        }
    }
};

export const startHostedWakeAlarms = (prisma: PrismaClient, config: Config, logger: Logger): void => {
    if (!hostedEnabled(config)) {
        return;
    }
    // Most ticks find nothing due, and the lock costs a database connection of its own (jobs-lock.ts), so the pool is
    // asked first. The pass reads again under the lock.
    const sweep = async (): Promise<void> => {
        if ((await prisma.sandbox.findFirst({ where: dueAlarms(new Date()), select: { id: true } })) !== null) {
            await runExclusive(config, JOB_HOSTED_WAKE, () => runHostedWakeAlarms({ prisma, config, logger }));
        }
    };
    const tick = (): void => void sweep().catch((error: Error) => logger.error({ err: error }, "hosted alarm sweep failed"));
    tick();
    setInterval(tick, 15_000).unref();
};
