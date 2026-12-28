import { errorMessage } from "@intentic/base/errors";
import type { Services } from "../../composition.js";
import type { HaltedBy } from "../../conversations/actor/conversation-halt.js";
import { type RunnerStop, runnerOf, type RunnerStopped, stopOnRunner } from "./runner-stops.js";

// The remote half of stopping a conversation. This lives below the agent layer so both Stop All and Move here can use it
// without a runner importing the turn engine.

export interface RemoteHaltDeps {
    readonly agents: Pick<Services["agents"], "entry">;
    readonly conversations: Pick<Services["conversations"], "state">;
    readonly logger: Pick<Services["logger"], "info" | "warn">;
    readonly runnerHub?: Pick<Services["runnerHub"], "client" | "offline"> | undefined;
}

export interface RemoteQuieted {
    jobs: number;
    watches: number;
    // A runner that could not apply the stop, distinct from jobs/watches already gone. One whose build is older than the
    // doors is not: asking it again changes nothing, and what it runs there was never stoppable from here.
    unreachable?: boolean;
}

/** Deliberately kept servers still running on a runner, which Move here must not strand without card controls. */
export const keptRemoteJobs = (services: Pick<RemoteHaltDeps, "conversations">, conversationId: string): number =>
    (services.conversations.state(conversationId)?.runnerJobs ?? []).filter((record) => record.handed === true && record.endedAt === undefined).length;

/** Stop All's remote half: ordinary remote jobs stop and every remote watch is disarmed. Kept servers stay up. */
export const quietRemoteHalted = async (services: RemoteHaltDeps, conversationId: string, by: HaltedBy): Promise<RemoteQuieted> => {
    const quieted: RemoteQuieted = { jobs: 0, watches: 0 };
    const entry = services.agents.entry(conversationId);
    const runnerHub = entry === undefined || runnerOf(entry) === undefined ? undefined : services.runnerHub;
    if (entry === undefined || runnerHub === undefined) {
        return quieted;
    }
    // Never throws: what this sandbox stopped for the same press stands, and a link that dropped mid-call is a runner out
    // of reach.
    const stop = (what: RunnerStop): Promise<RunnerStopped> =>
        stopOnRunner({ runnerHub }, entry, what).catch((error: unknown) => ({ stopped: false, reason: errorMessage(error) }));
    const jobs = (services.conversations.state(conversationId)?.runnerJobs ?? []).filter(
        (record) => record.handed !== true && record.endedAt === undefined && record.stoppedBy === undefined,
    );
    let reason: string | undefined;
    for (const record of jobs) {
        const answer = await stop({ kind: "job", jobId: record.id });
        if (answer.stopped) {
            quieted.jobs += 1;
        } else if (answer.older !== true) {
            reason ??= answer.reason;
        }
    }
    // Disarm all watches even when the last feed is stale: it is safer to ask than to leave a wake behind.
    const answer = await stop({ kind: "watch", watchId: undefined });
    quieted.watches = answer.stopped ? 1 : 0;
    if (answer.older !== true) {
        reason ??= answer.reason;
    }
    if (reason !== undefined) {
        quieted.unreachable = true;
        services.logger.warn({ conversationId, by, reason }, "cancel: the runner could not be reached to stop what the conversation left running there");
    }
    if (quieted.jobs + quieted.watches > 0) {
        services.logger.info({ conversationId, by, ...quieted }, "cancel: took away what would have woken the cancelled conversation on its runner");
    }
    return quieted;
};
