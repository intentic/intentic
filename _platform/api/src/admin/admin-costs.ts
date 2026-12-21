import type { AdminCosts } from "@intentic/api-contract";
import { FLY_VOLUME_GB_USD, hostedTier } from "@intentic/constants";
import type { PrismaClient } from "@intentic/prisma";
import type { Config } from "../config.js";

// Hosted machines and their warm pool (Fly): where the platform spends real money on users' behalf. Figures are computed against the config knobs they are spent under, so the panel renders promise vs. actual.

const TOP_OWNERS = 10;

/* WHAT EACH RUNG COST AND CHARGED THIS MONTH. Minutes are attributed to the rung the machine is on NOW rather than
 * the rung it was on when it spent them: a migration mid-month moves a few hours across the line, and carrying the
 * rung on every usage row to avoid that would be a column written for one panel. The disks are counted whether their
 * machines were awake or not, because that is how the provider counts them. */
const costByTier = (
    machines: readonly { tier: string; _count: { _all: number } }[],
    minutes: readonly { sandboxId: string | null; _sum: { minutes: number | null } }[],
    rungs: readonly { sandboxId: string; tier: string; volumeGb: number }[],
): AdminCosts[`hosted`][`byTier`] => {
    const spentBySandbox = new Map(minutes.map((row) => [row.sandboxId, row._sum.minutes ?? 0]));
    const totals = new Map<string, { minutes: number; volumeGb: number }>();
    for (const machine of rungs) {
        const running = totals.get(machine.tier) ?? { minutes: 0, volumeGb: 0 };
        totals.set(machine.tier, {
            minutes: running.minutes + (spentBySandbox.get(machine.sandboxId) ?? 0),
            volumeGb: running.volumeGb + machine.volumeGb,
        });
    }
    return machines
        .map((row) => {
            const rung = hostedTier(row.tier);
            const spent = totals.get(row.tier) ?? { minutes: 0, volumeGb: 0 };
            const flyUsd = (spent.minutes / 60) * rung.flyHourUsd + spent.volumeGb * FLY_VOLUME_GB_USD;
            return {
                tier: row.tier,
                machines: row._count._all,
                minutes: spent.minutes,
                flyUsd: Math.round(flyUsd * 100) / 100,
                priceUsd: rung.priceUsd * row._count._all,
            };
        })
        .sort((left, right) => right.flyUsd - left.flyUsd);
};

// The `YYYY-MM` key hosted-usage.ts bills by.
const utcMonthOf = (at: Date): string => at.toISOString().slice(0, 7);

export const adminCosts = async (prisma: PrismaClient, config: Config, now: () => Date = () => new Date()): Promise<AdminCosts> => {
    const at = now();
    const month = utcMonthOf(at);

    const [
        machines,
        awakeOrUncounted,
        idleWarned,
        monthAggregate,
        topSpenders,
        machinesByTier,
        minutesBySandbox,
        machineRungs,
        poolMachines,
    ] = await Promise.all([
        prisma.hostedMachine.count(),
        prisma.hostedMachine.count({ where: { wokeAt: { not: null } } }),
        prisma.hostedMachine.count({ where: { idleWarnedAt: { not: null } } }),
        prisma.hostedUsage.aggregate({ where: { month }, _sum: { minutes: true } }),
        prisma.hostedUsage.findMany({ where: { month }, orderBy: { minutes: `desc` }, take: TOP_OWNERS, select: { minutes: true, ownerId: true } }),
        // Machines and this month's minutes, grouped by the rung each machine is on right now.
        prisma.hostedMachine.groupBy({ by: [`tier`], _count: { _all: true } }),
        prisma.hostedUsage.groupBy({ by: [`sandboxId`], where: { month }, _sum: { minutes: true } }),
        prisma.hostedMachine.findMany({ select: { sandboxId: true, tier: true, volumeGb: true } }),
        // The whole pool: bounded by regions × poolSize plus strays, so reading the rows beats three group-bys.
        prisma.hostedPoolMachine.findMany({ select: { region: true, state: true, image: true } }),
    ]);

    // Names for the top spenders, one bounded lookup instead of a join on every row.
    const spenderUsers = await prisma.user.findMany({
        where: { id: { in: topSpenders.map((row) => row.ownerId) } },
        select: { id: true, email: true },
    });
    const emailOf = new Map(spenderUsers.map((user) => [user.id, user.email]));

    const poolByRegion = new Map<string, { building: number; ready: number; claimed: number; staleImage: number }>();
    for (const machine of poolMachines) {
        const region = poolByRegion.get(machine.region) ?? { building: 0, ready: 0, claimed: 0, staleImage: 0 };
        if (machine.state === `building` || machine.state === `ready` || machine.state === `claimed`) {
            region[machine.state] += 1;
        }
        if (machine.image !== config.hosted.image) {
            region.staleImage += 1;
        }
        poolByRegion.set(machine.region, region);
    }

    return {
        hosted: {
            machines,
            awakeOrUncounted,
            idleWarned,
            monthMinutes: monthAggregate._sum.minutes ?? 0,
            monthlyHoursCap: config.hosted.monthlyHours,
            // Rows cascade with the user; an unresolved email is a mid-read deletion race, dropped rather than
            // invented.
            topOwners: topSpenders.flatMap((row) => {
                const email = emailOf.get(row.ownerId);
                return email === undefined ? [] : [{ email, minutes: row.minutes }];
            }),
            byTier: costByTier(machinesByTier, minutesBySandbox, machineRungs),
            pool: [...poolByRegion.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([region, counts]) => ({ region, ...counts })),
            poolSize: config.hosted.poolSize,
            image: config.hosted.image,
        },
    };
};
