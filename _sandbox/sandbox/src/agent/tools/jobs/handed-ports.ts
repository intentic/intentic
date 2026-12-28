import type { Logger } from "pino";
import type { ConversationActors } from "../../../conversations/actor/conversation-actors.js";
import type { ListeningPort } from "../../../ports/port-scan.js";
import { portClaims, type PortClaim } from "./port-owners.js";
import { type BackgroundJob, handJobOver, type Holders, JOBS, jobFinished } from "./background-jobs.js";

// The job's fate survives restarts. Its displayed ports are a projection of the latest scan.
// A few bounded checks also update the job card when nobody has the ports view open.

export interface HandedPortsDeps {
    readonly conversations: Pick<ConversationActors, "holdings" | "send">;
    readonly logger: Pick<Logger, "info" | "warn">;
}

/** The running jobs left for the person that listened nowhere the sandbox saw when they were handed over. */
export const portlessHandedJobs = (actors: Holders): readonly BackgroundJob[] =>
    actors
        .holdings(JOBS)
        .entries()
        .map(([, record]) => record)
        .filter((record) => record.fate === "handed" && (record.ports ?? []).length === 0 && !jobFinished(record.job))
        .map((record) => record.job);

// Reconcile changed ports as well as late starts. An unreadable pane leaves a hint, never a live claim.
export const reattributeHandedPorts = async (
    deps: HandedPortsDeps,
    listeners: readonly ListeningPort[],
    conversationOf: (session: string) => string | undefined = () => undefined,
): Promise<Map<ListeningPort, PortClaim>> => {
    const { claims, handed, portsOf } = await portClaims(deps.conversations, listeners, conversationOf);
    for (const job of handed) {
        const record = deps.conversations.holdings(JOBS).get(job.id);
        if (record?.job !== job || record.fate !== "handed" || jobFinished(job)) {
            continue;
        }
        const ports = [...(portsOf.get(job) ?? [])];
        // Don't erase the hint while a present listener cannot be attributed.
        if (!ports.length && listeners.some((row) => record.ports?.includes(row.port) && claims.get(row)?.uncertain)) {
            continue;
        }
        if (record.ports?.length === ports.length && ports.every((port, i) => record.ports?.[i] === port)) {
            continue;
        }
        handJobOver(deps.conversations, job, ports);
    }
    return claims;
};

// After the ending that handed a job over listening nowhere: soon, for a server still starting, then less often.
const RECHECK_MS = [5_000, 20_000, 60_000, 180_000] as const;

/** Looks again for the ports of the jobs left for the person with none, on RECHECK_MS, until none is left without one. */
export const recheckHandedPorts = (deps: HandedPortsDeps & { readonly scanPorts: () => Promise<readonly ListeningPort[]> }, at = 0): void => {
    const delay = RECHECK_MS[at];
    if (delay === undefined) {
        return;
    }
    // allow(product-polling): a socket starting to listen is announced to nobody; four looks, further apart each time, while a job left for the person listens nowhere, then none.
    const timer = setTimeout(() => {
        if (portlessHandedJobs(deps.conversations).length === 0) {
            return;
        }
        void deps
            .scanPorts()
            .then((listeners) => reattributeHandedPorts(deps, listeners))
            .catch((error: Error) => {
                deps.logger.warn({ err: error }, "background job: the ports could not be scanned for jobs left for the person");
            })
            .finally(() => {
                recheckHandedPorts(deps, at + 1);
            });
    }, delay);
    // A recheck never holds the daemon up.
    timer.unref();
};
