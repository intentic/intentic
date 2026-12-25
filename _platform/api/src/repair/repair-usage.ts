import type { PrismaClient } from "@intentic/prisma";
import { utcDayOf } from "@intentic/sandbox-contract/time/zone";
import type { Logger } from "pino";
import type { Config } from "../config.js";
import { DAY_MS } from "../durations.js";

interface RepairAllowance {
    readonly allowance: number;
    readonly used: number;
    readonly remaining: number;
    readonly resetsAt: string;
}

// The allowance is counted in UTC days, and is whole again when the next one starts.
const keyOf = (userId: string, now: Date) => ({ userId_day: { userId, day: utcDayOf(now.getTime()) } });

const allowanceAt = (config: Config, used: number, now: Date): RepairAllowance => ({
    allowance: config.repair.dailyTurns,
    used,
    remaining: Math.max(0, config.repair.dailyTurns - used),
    resetsAt: new Date((Math.floor(now.getTime() / DAY_MS) + 1) * DAY_MS).toISOString(),
});

export const repairStatus = async (prisma: PrismaClient, config: Config, userId: string, now: Date): Promise<RepairAllowance> =>
    allowanceAt(config, (await prisma.repairUsage.findUnique({ where: keyOf(userId, now) }))?.turns ?? 0, now);

export const spendRepairTurn = async (prisma: PrismaClient, config: Config, userId: string, now: Date): Promise<RepairAllowance & { allowed: boolean }> => {
    const where = keyOf(userId, now);
    const { turns } = await prisma.repairUsage.upsert({ where, create: { ...where.userId_day, turns: 1 }, update: { turns: { increment: 1 } } });
    return { ...allowanceAt(config, turns, now), allowed: turns <= config.repair.dailyTurns };
};

// Gives back a turn that never got an answer: non-throwing, since the caller still owes its reply, and a refund that did
// not land is logged rather than dropped.
export const refundRepairTurn = async (prisma: PrismaClient, logger: Logger, userId: string, now: Date): Promise<void> => {
    const where = keyOf(userId, now);
    try {
        await prisma.repairUsage.update({ where, data: { turns: { decrement: 1 } } });
    } catch (error) {
        logger.error({ err: error, ...where.userId_day }, `repair: refunding an unanswered turn failed; it stays spent`);
    }
};
