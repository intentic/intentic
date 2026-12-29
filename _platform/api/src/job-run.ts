import type { PrismaClient } from "@intentic/prisma";

/* A JOB WHOSE INTERVAL OUTLASTS THE PROCESS (2026-12-29). The hosted canary ran on a six-hour timer that began again with
 * every start of the api, and a day of releases restarts it every half hour, so it never ran. Such a job looks often and
 * runs when the database says its interval has passed, whichever process ran it last. */

// A run its process did not live to finish says nothing, so it is due again this long after it began rather than a whole
// interval later; not at once, since the job may be what ended it.
const UNFINISHED_AFTER_MS = 30 * 60_000;

/** Runs `work` when the job's last run began at least `everyMs` ago, or was cut off. Answers whether it ran. Called under
 * the job's lock (jobs-lock.ts `runExclusive`), which is what makes the read and the write one step. */
export const runWhenDue = async (
    prisma: Pick<PrismaClient, "jobRun">,
    job: string,
    everyMs: number,
    work: () => Promise<void>,
    now: () => number = Date.now,
): Promise<boolean> => {
    const last = await prisma.jobRun.findUnique({ where: { job } });
    if (last !== null && now() - last.startedAt.getTime() < (last.endedAt === null ? Math.min(UNFINISHED_AFTER_MS, everyMs) : everyMs)) {
        return false;
    }
    const started = { startedAt: new Date(now()), endedAt: null };
    await prisma.jobRun.upsert({ where: { job }, create: { job, ...started }, update: started });
    await work();
    await prisma.jobRun.update({ where: { job }, data: { endedAt: new Date(now()) } });
    return true;
};
