import type { PrismaClient } from "@intentic/prisma";
import { runWhenDue } from "./job-run.js";

// A job's interval counted from its last run in the database, whichever process that was.

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

interface Row {
    job: string;
    startedAt: Date;
    endedAt: Date | null;
}

const table = () => {
    let row: Row | null = null;
    const jobRun = {
        findUnique: async () => row,
        upsert: async ({ create }: { create: Row }) => (row = { ...create }),
        update: async ({ data }: { data: Partial<Row> }) => (row = { ...(row as Row), ...data }),
    };
    return { jobRun } as unknown as Pick<PrismaClient, "jobRun">;
};

it(`runs the first time, then once an interval, however often a new process asks`, async () => {
    const prisma = table();
    const work = jest.fn(async () => undefined);
    const ranAt: number[] = [];
    // A process every 25 minutes, each asking five minutes in, over a day.
    for (let at = 0; at < 24 * HOUR; at += 25 * MINUTE) {
        if (await runWhenDue(prisma, `canary`, 6 * HOUR, work, () => at + 5 * MINUTE)) {
            ranAt.push(at / HOUR);
        }
    }
    expect(work).toHaveBeenCalledTimes(4);
    expect(ranAt[0]).toBe(0);
    for (const [index, at] of ranAt.slice(1).entries()) {
        expect(at - (ranAt[index] ?? 0)).toBeGreaterThanOrEqual(6);
        expect(at - (ranAt[index] ?? 0)).toBeLessThan(6.5);
    }
});

it(`runs one cut off by a restart again after half an hour, not a whole interval later`, async () => {
    const prisma = table();
    await expect(
        runWhenDue(
            prisma,
            `canary`,
            6 * HOUR,
            () => Promise.reject(new Error(`killed`)),
            () => 0,
        ),
    ).rejects.toThrow(`killed`);
    const work = jest.fn(async () => undefined);
    expect(await runWhenDue(prisma, `canary`, 6 * HOUR, work, () => 29 * MINUTE)).toBe(false);
    expect(await runWhenDue(prisma, `canary`, 6 * HOUR, work, () => 30 * MINUTE)).toBe(true);
    expect(await runWhenDue(prisma, `canary`, 6 * HOUR, work, () => 61 * MINUTE)).toBe(false);
});
