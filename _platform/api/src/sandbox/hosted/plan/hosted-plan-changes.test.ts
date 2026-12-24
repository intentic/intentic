import { FREE_TIER, PAID_TIERS, type HostedTier } from "@intentic/constants";
import type { PrismaClient } from "@intentic/prisma";
import { unstubbed } from "@intentic/testing";
import type { Logger } from "pino";
import { configSchema } from "../../../config.js";
import { applyDuePlanChanges, PLAN_CHANGE_TRIES, runPlanChange } from "./hosted-plan-changes.js";

// When a waiting plan change is applied: a downgrade not under somebody working in the sandbox, a failed resize asked
// again ever later and only so often, and a change already in place cleared rather than resized for nothing.

const NOW = new Date(`2026-12-26T14:00:00Z`);
const HOUR_MS = 60 * 60 * 1000;
const standard = (): HostedTier => {
    const tier = PAID_TIERS[0];
    if (tier === undefined) {
        throw new Error(`these tests need a paid rung`);
    }
    return tier;
};
const STANDARD = standard();

// No Fly token: a resize this reaches is refused at once ("this platform does not run hosted machines"), so these
// tests see which machines the job tried, never a provider call.
const config = configSchema.parse({ database: { url: `postgres://x` }, betterAuth: { secret: `s` }, webOrigin: `https://app.test` });
const logger = unstubbed<Logger>(`logger`, { info: jest.fn(), warn: jest.fn(), error: jest.fn() });

interface Due {
    sandboxId: string;
    tier: string;
    planTo: string;
    planAt: Date;
    wokeAt: Date | null;
    // When each failed try ended, newest first.
    failedAt?: Date[];
}

const job = (due: Due[]) => {
    const findUnique = jest.fn(async (_args: { where: { sandboxId: string } }) => null);
    const fake = {
        hostedMachine: { findMany: jest.fn(async () => due.map((row) => ({ id: `machine-${row.sandboxId}`, ...row }))), findUnique },
        // Every failed try of the change now waiting, by the machine's own row id and since the change fell due.
        hostedMigration: {
            findMany: jest.fn(async ({ where, take }: { where: { hostedMachineId: string; toTier: string; startedAt: { gte: Date } }; take: number }) => {
                const row = due.find(({ sandboxId }) => `machine-${sandboxId}` === where.hostedMachineId);
                expect(where).toMatchObject({ toTier: row?.planTo, startedAt: { gte: row?.planAt } });
                return (row?.failedAt ?? []).slice(0, take).map((finishedAt) => ({ startedAt: finishedAt, finishedAt }));
            }),
        },
    };
    // SAFETY: the job reads only the due machines, each one's failed tries and, per machine it tries, that machine;
    // any other member throws by name.
    const prisma = unstubbed<PrismaClient>(`prisma`, fake as never);
    return { prisma, tried: () => findUnique.mock.calls.map(([args]) => args.where.sandboxId) };
};

describe(`applying the plan changes that are due`, () => {
    it(`waits for an awake machine to sleep before a downgrade, but not past the grace`, async () => {
        const { prisma, tried } = job([
            { sandboxId: `awake`, tier: STANDARD.id, planTo: FREE_TIER.id, planAt: new Date(NOW.getTime() - HOUR_MS), wokeAt: NOW },
            { sandboxId: `asleep`, tier: STANDARD.id, planTo: FREE_TIER.id, planAt: new Date(NOW.getTime() - HOUR_MS), wokeAt: null },
            { sandboxId: `long-awake`, tier: STANDARD.id, planTo: FREE_TIER.id, planAt: new Date(NOW.getTime() - 7 * HOUR_MS), wokeAt: NOW },
        ]);
        expect(await applyDuePlanChanges(prisma, config, logger, NOW)).toBe(2);
        expect(tried()).toEqual([`asleep`, `long-awake`]);
    });

    const failedTimes = (count: number, lastHoursAgo: number): Due => ({
        sandboxId: `${count} failed, ${lastHoursAgo} h ago`,
        tier: FREE_TIER.id,
        planTo: STANDARD.id,
        planAt: new Date(NOW.getTime() - 48 * HOUR_MS),
        wokeAt: null,
        failedAt: Array.from({ length: count }, (_, at) => new Date(NOW.getTime() - (lastHoursAgo + at) * HOUR_MS)),
    });

    it(`tries a failed change again half an hour later, then twice as long after each failure`, async () => {
        const { prisma, tried } = job([
            failedTimes(1, 0.4), failedTimes(1, 0.5),
            failedTimes(2, 0.9), failedTimes(2, 1),
            failedTimes(3, 1.9), failedTimes(3, 2),
            failedTimes(PLAN_CHANGE_TRIES - 1, 7.9), failedTimes(PLAN_CHANGE_TRIES - 1, 8),
        ]);
        await applyDuePlanChanges(prisma, config, logger, NOW);
        expect(tried()).toEqual([`1 failed, 0.5 h ago`, `2 failed, 1 h ago`, `3 failed, 2 h ago`, `${PLAN_CHANGE_TRIES - 1} failed, 8 h ago`]);
    });

    it(`leaves a change that failed every try it gets to a person`, async () => {
        const { prisma, tried } = job([failedTimes(PLAN_CHANGE_TRIES, 1_000)]);
        expect(await applyDuePlanChanges(prisma, config, logger, NOW)).toBe(0);
        expect(tried()).toEqual([]);
    });
});

describe(`one sandbox's waiting change`, () => {
    it(`clears a change the machine already stands on, without resizing it, and keeps it paid on a paid tier`, async () => {
        const updateMany = jest.fn(async (_args: object) => ({ count: 1 }));
        const machine = { sandboxId: `s1`, tier: STANDARD.id, paid: true, planTo: STANDARD.id, planAt: NOW };
        // SAFETY: a change already in place is cleared from the machine's own row and nothing else is read.
        const prisma = unstubbed<PrismaClient>(`prisma`, { hostedMachine: { findUnique: jest.fn(async () => machine), updateMany } } as never);
        await runPlanChange(prisma, config, logger, `s1`);
        expect(updateMany.mock.calls).toEqual([[{ where: { sandboxId: `s1`, planTo: STANDARD.id }, data: { planTo: null, planAt: null, paid: true } }]]);
    });
});
