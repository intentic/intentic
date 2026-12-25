import type { AdminCosts } from "@intentic/api-contract";
import { FLY_VOLUME_GB_USD, hostedTier } from "@intentic/constants";
import type { PrismaClient } from "@intentic/prisma";
import type { Config } from "../config.js";
import { usageMonth } from "../sandbox/hosted/hosted-usage.js";

// Hosted machines and their warm pool (Fly): where the platform spends real money on users' behalf. Figures are computed against the config knobs they are spent under, so the panel renders promise vs. actual.

const TOP_OWNERS = 10;

/* WHAT EACH RUNG COST AND CHARGED THIS MONTH. Minutes are attributed to the rung the machine is on NOW rather than
 * the rung it was on when it spent them: a migration mid-month moves a few hours across the line, and carrying the
 * rung on every usage row to avoid that would be a column written for one panel. The disks are counted whether their
 * machines were awake or not, because that is how the provider counts them. */
const costByTier = (
    machines: readonly { sandboxId: string; tier: string; volumeGb: number }[],
    minutesOf: ReadonlyMap<string | null, number>,
): AdminCosts[`hosted`][`byTier`] => {
    const totals = new Map<string, { machines: number; minutes: number; volumeGb: number }>();
    for (const machine of machines) {
        const running = totals.get(machine.tier) ?? { machines: 0, minutes: 0, volumeGb: 0 };
        totals.set(machine.tier, {
            machines: running.machines + 1,
            minutes: running.minutes + (minutesOf.get(machine.sandboxId) ?? 0),
            volumeGb: running.volumeGb + machine.volumeGb,
        });
    }
    return [...totals]
        .map(([tier, spent]) => {
            const rung = hostedTier(tier);
            const flyUsd = (spent.minutes / 60) * rung.flyHourUsd + spent.volumeGb * FLY_VOLUME_GB_USD;
            return { tier, machines: spent.machines, minutes: spent.minutes, flyUsd: Math.round(flyUsd * 100) / 100, priceUsd: rung.priceUsd * spent.machines };
        })
        .toSorted((left, right) => right.flyUsd - left.flyUsd);
};

export const adminCosts = async (prisma: PrismaClient, config: Config): Promise<AdminCosts> => {
    const month = usageMonth(new Date());

    const [machines, monthAggregate, topSpenders, minutesBySandbox, poolMachines] = await Promise.all([
        prisma.hostedMachine.findMany({ select: { sandboxId: true, tier: true, volumeGb: true, wokeAt: true, idleWarnedAt: true } }),
        prisma.hostedUsage.aggregate({ where: { month }, _sum: { minutes: true } }),
        // By owner: one with several sandboxes holds a usage row for each.
        prisma.hostedUsage.groupBy({ by: [`ownerId`], where: { month }, _sum: { minutes: true }, orderBy: { _sum: { minutes: `desc` } }, take: TOP_OWNERS }),
        prisma.hostedUsage.groupBy({ by: [`sandboxId`], where: { month }, _sum: { minutes: true } }),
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
            machines: machines.length,
            awakeOrUncounted: machines.filter((machine) => machine.wokeAt !== null).length,
            idleWarned: machines.filter((machine) => machine.idleWarnedAt !== null).length,
            monthMinutes: monthAggregate._sum.minutes ?? 0,
            monthlyHoursCap: config.hosted.monthlyHours,
            // Rows cascade with the user; an unresolved email is a mid-read deletion race, dropped rather than
            // invented.
            topOwners: topSpenders.flatMap((row) => {
                const email = emailOf.get(row.ownerId);
                return email === undefined ? [] : [{ email, minutes: row._sum.minutes ?? 0 }];
            }),
            byTier: costByTier(machines, new Map(minutesBySandbox.map((row) => [row.sandboxId, row._sum.minutes ?? 0]))),
            pool: [...poolByRegion.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([region, counts]) => ({ region, ...counts })),
            poolSize: config.hosted.poolSize,
            image: config.hosted.image,
        },
    };
};
