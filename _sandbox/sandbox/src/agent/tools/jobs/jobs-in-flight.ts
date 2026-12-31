import { dirname } from "node:path";
import type { Services } from "../../../composition.js";
import { isOver } from "../../../conversations/registry/archive.js";
import { sandboxPathOf } from "../../../conversations/worktrees/sandbox-dirs.js";
import { defineInFlight } from "../../../seams/restart/in-flight.js";
import { heldRecords } from "../../../sessions/held-files.js";
import { adoptBackgroundJobs } from "./background-adoption.js";
import { type JobRecord, jobWritten, leftJailedJobs, leftJobs, restoreBackgroundJobs } from "./background-jobs.js";
import { settleLost, settleLostRuns } from "./job-files.js";
import { letGoOfJail } from "./jailed/jail.js";
import { forgetJailedJob } from "./jailed/jailed-job-records.js";
import { endConversationJails, jailedJobsStillRunning, reviewJailedJobs } from "./jailed/jailed-jobs.js";
import { keptJobReceipts, reportLostKeptJobs } from "./kept-job-records.js";

// The agent commands a restart left, as boot recovers them (bootstrap/restart/in-flight-kinds.ts): each job's own file in its capture
// dir, and, beside the history volume, the receipt of one kept for the person.

/**
 * Every run the restart took down has its end written for it first, so the watch waiting on it reports the loss at its
 * first look (job-files.ts); then each job still running is taken back, and one whose turn died before adopting it is
 * adopted now, or its ending would reach nobody.
 */
export const backgroundJobsInFlight = defineInFlight({
    name: "background jobs",
    read: () => leftJobs(),
    recover: async (services: Pick<Services, "conversations" | "logger">, left) => {
        const lost = await settleLostRuns().catch((error: Error) => {
            services.logger.warn({ err: error }, "agent commands the restart took down could not be written down, their watches wait out their deadlines");
            return [];
        });
        if (lost.length > 0) {
            services.logger.warn({ dirs: lost }, "agent commands the restart took down were written down as lost, their watches report it now");
        }
        const jobs = restoreBackgroundJobs(services.conversations, left);
        // The end of one that never started is there before the watches come back to look for it.
        await Promise.all(left.map(({ job }) => jobWritten(job)));
        if (jobs.length > 0) {
            services.logger.info({ jobs: jobs.length }, "background jobs still running were taken back, their terminals are spared");
        }
        // An agent held over the restart may still wait on its own: whoever ends one instead of going on with it hands its
        // jobs to a watch then (run/held/held-attach.ts).
        const held = new Set((await heldRecords()).map(({ record }) => record?.conversationId));
        for (const conversationId of new Set(jobs.map((job) => job.conversationId).filter((id) => !held.has(id)))) {
            // The restart cut the turn that would have adopted them: nobody chose to wait on these.
            void adoptBackgroundJobs(services.conversations, conversationId, services.logger, { cut: true });
        }
    },
});

// Writes the end of each jailed job a restart took down: the ones on record, and any a watch still waits on, which a daemon
// before the records left with nothing else to know it by.
const lostInJails = async ({ watchJournal }: Pick<Services, "watchJournal">, gone: readonly JobRecord[]): Promise<readonly string[]> => {
    const watched = (await watchJournal.list()).flatMap(({ signalPath }) => (signalPath === undefined || sandboxPathOf(signalPath) === undefined ? [] : [dirname(signalPath)]));
    return settleLost([...new Set([...gone.map(({ job }) => job.dir), ...watched])]);
};

/**
 * The same for the jobs of jailed turns, whose dirs are in their jails: taken back off the daemon's own records, and only
 * one whose runner is found in its jail, which the boot sweep left standing for it (jailed/jailed-jobs.ts). A jail whose
 * conversation is over, or may reach less than when it was made, is ended first: nobody watched that while no daemon ran.
 */
export const jailedJobsInFlight = defineInFlight({
    name: "jailed background jobs",
    claim: "roots",
    read: async (services: Pick<Services, "config">) => leftJailedJobs(services.config.historyRoot),
    recover: async (services: Pick<Services, "config" | "conversations" | "logger" | "agents" | "principalChain" | "members" | "ownerEmail" | "watchJournal">, left) => {
        const { conversations, logger, config } = services;
        const standing = await jailedJobsStillRunning(left);
        const alive = new Set(standing.map((record) => record.job.id));
        const lost = await lostInJails(services, left.filter(({ job }) => !alive.has(job.id))).catch((error: Error) => {
            logger.warn({ err: error }, "agent commands the restart took down in jails could not be written down, their watches wait out their deadlines");
            return [];
        });
        if (lost.length > 0) {
            logger.warn({ dirs: lost }, "agent commands the restart took down in jails were written down as lost, their watches report it now");
        }
        for (const record of left.filter(({ job }) => !alive.has(job.id))) {
            await forgetJailedJob(config.historyRoot, record.job.id);
        }
        const jobs = restoreBackgroundJobs(conversations, standing);
        await Promise.all(standing.map((record) => letGoOfJail(record.jail)));
        const over = new Set(jobs.map((job) => job.conversationId).filter((id) => isOver(services.agents, id) !== false));
        for (const conversationId of over) {
            await endConversationJails(conversations, conversationId).catch((error: Error) => logger.warn({ err: error, conversationId }, "a jail left by a conversation that is over could not be ended"));
        }
        await reviewJailedJobs(services);
        if (jobs.length > 0) {
            logger.info({ jobs: jobs.length }, "background jobs still running in jails were taken back, their jails stand until they end");
        }
        for (const conversationId of new Set(jobs.map((job) => job.conversationId).filter((id) => !over.has(id)))) {
            void adoptBackgroundJobs(conversations, conversationId, logger, { cut: true });
        }
    },
});

/** A kept command cannot be replayed after a container loss: each one gone is said in Activity, then its receipt retired. */
export const keptJobsInFlight = defineInFlight({
    name: "kept jobs",
    claim: "container",
    read: async (services: Pick<Services, "config">) => keptJobReceipts(services.config.historyRoot),
    recover: async (services: Pick<Services, "config" | "activity">, left) => reportLostKeptJobs(services.config.historyRoot, left, services.activity),
});
