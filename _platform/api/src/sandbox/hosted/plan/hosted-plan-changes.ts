import { hostedTier, isHostedTierId } from "@intentic/constants";
import type { PrismaClient } from "@intentic/prisma";
import type { Logger } from "pino";
import type { Config } from "../../../config.js";
import { MINUTE_MS } from "../../../durations.js";
import { JOB_HOSTED_PLAN, runExclusive } from "../../../jobs-lock.js";
import { hostedEnabled } from "../hosted.js";
import { migrateHosted } from "../migrate/hosted-migrate.js";
import { isPaidTier } from "./plan-change.js";

/* APPLIES A SANDBOX'S WAITING PLAN CHANGE TO ITS MACHINE: the resize an upgrade was paid for (started at once by the
 * route or the checkout webhook, in the background), and the downgrade a renewal date brought (this module's job). A
 * resize that fails leaves the change waiting, and the job tries it again a few times, ever further apart; after that
 * it waits for a person (the owner's Try again, an operator told by admin-attention.ts). Nothing here bills anything. */

// How often the job looks for due changes: a downgrade lands within this of its renewal date.
const TICK_MS = 10 * MINUTE_MS;
// A failed resize is tried again no sooner than this after it ended, so a provider at capacity is not asked every tick.
// Each failure doubles it: 30 minutes, then 1, 2, 4 and 8 hours.
const RETRY_AFTER_MS = 30 * MINUTE_MS;
// How many tries one change gets, the first included; the last is some 16 hours after it. A try that fails late restarts
// the owner's machine twice (onto the new size, and back) and leaves a snapshot, so it never goes on for good, as it did
// every half hour until 2026-12-24.
export const PLAN_CHANGE_TRIES = 6;
// A due downgrade waits for its machine to sleep, so nobody's session restarts under them, but not past this.
const AWAKE_GRACE_MS = 6 * 60 * MINUTE_MS;

const priceOf = (tier: string): number => (isHostedTierId(tier) ? hostedTier(tier).priceUsd : 0);

/** Resizes one sandbox's machine to its waiting plan, and clears the change once the machine is on it. Never throws. */
export const runPlanChange = async (prisma: PrismaClient, config: Config, logger: Logger, sandboxId: string): Promise<void> => {
    const machine = await prisma.hostedMachine.findUnique({
        where: { sandboxId },
        include: { sandbox: { select: { ownerId: true, token: true, owner: { select: { email: true } } } } },
    });
    const target = machine?.planTo ?? null;
    if (machine === null || target === null) {
        return;
    }
    const settled = { planTo: null, planAt: null, paid: isPaidTier(target) && machine.paid };
    if (target === machine.tier || !isHostedTierId(target)) {
        await prisma.hostedMachine.updateMany({ where: { sandboxId, planTo: target }, data: settled });
        return;
    }
    try {
        const migration = await migrateHosted(prisma, config, logger, machine, { tier: target }, machine.sandbox.owner.email.toLowerCase());
        if (migration.state === `done`) {
            // Only the change this run applied: one the owner replaced meanwhile is theirs to keep.
            await prisma.hostedMachine.updateMany({ where: { sandboxId, planTo: target }, data: settled });
            logger.info({ sandboxId, tier: target }, `hosted plan: sandbox is on its new plan`);
        }
    } catch (error) {
        logger.warn({ err: error, sandboxId, tier: target }, `hosted plan: resizing to the new plan did not finish; the change stays waiting`);
    }
};

/** Starts the resize without waiting for it: the request that paid for it answers in a second, the resize takes minutes. */
export const kickPlanChange = (prisma: PrismaClient, config: Config, logger: Logger, sandboxId: string): void => {
    void runPlanChange(prisma, config, logger, sandboxId);
};

/** When each failed try of the change now waiting on this machine ended, newest first and no more than count: a change
 *  asked for anew starts over. */
const failedTriesOf = async (prisma: PrismaClient, machine: { id: string; planTo: string; planAt: Date }): Promise<Date[]> => {
    const failed = await prisma.hostedMigration.findMany({
        where: { hostedMachineId: machine.id, toTier: machine.planTo, startedAt: { gte: machine.planAt }, state: { in: [`failed`, `rolledBack`] } },
        orderBy: { startedAt: `desc` },
        take: PLAN_CHANGE_TRIES,
        select: { startedAt: true, finishedAt: true },
    });
    return failed.map((row) => row.finishedAt ?? row.startedAt);
};

/** The due changes the job has stopped trying, each with whose sandbox it is: paid for or promised, and waiting on a person. */
export const stalledPlanChanges = async (prisma: PrismaClient, now: Date) => {
    const due = await prisma.hostedMachine.findMany({
        where: { planTo: { not: null }, planAt: { lte: now }, migratingId: null },
        select: { id: true, tier: true, planTo: true, planAt: true, sandbox: { select: { id: true, name: true, owner: { select: { email: true } } } } },
    });
    const stalled = await Promise.all(
        due.map(async ({ id, tier, planTo, planAt, sandbox }) => {
            if (planTo === null || planAt === null || planTo === tier) {
                return [];
            }
            const failed = await failedTriesOf(prisma, { id, planTo, planAt });
            const [last] = failed;
            return last !== undefined && failed.length >= PLAN_CHANGE_TRIES ? [{ sandbox, from: tier, to: planTo, lastTriedAt: last }] : [];
        }),
    );
    return stalled.flat();
};

// Whether the job may try a change whose earlier tries failed at these times.
const mayTry = (failed: readonly Date[], now: Date): boolean => {
    const [last] = failed;
    return last === undefined || (failed.length < PLAN_CHANGE_TRIES && now.getTime() - last.getTime() >= RETRY_AFTER_MS * 2 ** (failed.length - 1));
};

/**
 * Every change that is due, one machine at a time: a downgrade once its machine sleeps (or has been awake past the
 * grace), one whose resize failed once the last try is old enough and while it has tries left. Answers how many it tried.
 */
export const applyDuePlanChanges = async (prisma: PrismaClient, config: Config, logger: Logger, now: Date = new Date()): Promise<number> => {
    const due = await prisma.hostedMachine.findMany({
        where: { planTo: { not: null }, planAt: { lte: now }, migratingId: null },
        select: { id: true, sandboxId: true, tier: true, planTo: true, planAt: true, wokeAt: true },
    });
    let tried = 0;
    for (const machine of due) {
        const { id, planTo, planAt } = machine;
        if (planTo === null || planAt === null) {
            continue;
        }
        const down = priceOf(planTo) < priceOf(machine.tier);
        const pastGrace = now.getTime() - planAt.getTime() >= AWAKE_GRACE_MS;
        if (down && machine.wokeAt !== null && !pastGrace) {
            continue;
        }
        // sequential, one machine at a time: a resize holds its machine for minutes and the provider rate-limits
        if (planTo !== machine.tier && !mayTry(await failedTriesOf(prisma, { id, planTo, planAt }), now)) {
            continue;
        }
        tried += 1;
        await runPlanChange(prisma, config, logger, machine.sandboxId);
    }
    return tried;
};

export const startHostedPlanChanges = (prisma: PrismaClient, config: Config, logger: Logger): void => {
    if (!hostedEnabled(config)) {
        return;
    }
    const tick = async (): Promise<void> => {
        try {
            await runExclusive(config, JOB_HOSTED_PLAN, async () => {
                const tried = await applyDuePlanChanges(prisma, config, logger);
                if (tried > 0) {
                    logger.info({ tried }, `hosted plan: applied the plan changes that were due`);
                }
            });
        } catch (error) {
            logger.error({ err: error }, `hosted plan: the plan-change job failed`);
        }
    };
    void tick();
    setInterval(() => void tick(), TICK_MS);
};
