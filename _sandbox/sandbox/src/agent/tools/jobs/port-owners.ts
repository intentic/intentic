import { AGENT_SESSION_PREFIX, JOB_SESSION_PREFIX } from "@intentic/sandbox-contract/session-names";
import type { ListeningPort } from "../../../ports/port-scan.js";
import { procFile } from "../../../seams/session-processes.js";
import { type BackgroundJob, type Holders, JOBS, jobFinished } from "./background-jobs.js";
import { runnerArgv } from "./job-processes.js";

export interface PortOwner {
    readonly conversationId: string;
    readonly jobId?: string;
    readonly label?: string;
}

export interface PortClaim {
    readonly owner?: PortOwner;
    readonly job?: Required<PortOwner>;
    readonly uncertain?: boolean;
}

const ownerOf = (job: BackgroundJob) => ({ conversationId: job.conversationId, jobId: job.id, label: job.label });

// Both turn close and the ports list use this join. A session can identify a conversation,
// but only the actual runner pane identifies which job is listening for a handover.
export const portClaims = async (
    actors: Holders,
    listeners: readonly ListeningPort[],
    conversationOf: (session: string) => string | undefined = () => undefined,
    read = procFile,
) => {
    const panes = new Set(listeners.flatMap(({ pane }) => (pane === undefined ? [] : [pane])));
    const commands = new Map(await Promise.all([...panes].map(async (pid) => [pid, await read(`/proc/${pid}/cmdline`).catch(() => "")] as const)));
    const byRunner = new Map<string, BackgroundJob>();
    const sessions = new Map<string, BackgroundJob[]>();
    const portsOf = new Map<BackgroundJob, Set<number>>();
    const handed = new Set<BackgroundJob>();
    const hints = new Set<number>();
    for (const [, record] of actors.holdings(JOBS).entries()) {
        const { job } = record;
        if (jobFinished(job)) {
            continue;
        }
        byRunner.set(runnerArgv(job.dir), job);
        const jobs = sessions.get(job.session) ?? [];
        jobs.push(job);
        sessions.set(job.session, jobs);
        if (record.fate === "handed") {
            handed.add(job);
            for (const port of record.ports ?? []) {
                hints.add(port);
            }
        }
    }
    const claims = new Map<ListeningPort, PortClaim>();
    for (const listener of listeners) {
        const { session, pane, port } = listener;
        const job = pane === undefined ? undefined : byRunner.get(commands.get(pane) ?? "");
        const known = session === undefined ? undefined : conversationOf(session);
        if (job && (session === undefined || job.session === session) && (known === undefined || known === job.conversationId)) {
            const owner = ownerOf(job);
            const ports = portsOf.get(job) ?? new Set<number>();
            ports.add(port);
            portsOf.set(job, ports);
            claims.set(listener, handed.has(job) ? { owner, job: owner } : { owner });
            continue;
        }
        const jobs = session === undefined ? [] : (sessions.get(session) ?? []);
        const conversationId = known ?? jobs[0]?.conversationId;
        if (job || jobs.some((other) => other.conversationId !== conversationId)) {
            claims.set(listener, { uncertain: true });
        } else if (conversationId !== undefined) {
            const only = jobs.length === 1 ? jobs[0] : undefined;
            claims.set(listener, { owner: only && pane === undefined ? ownerOf(only) : { conversationId } });
        } else if (session === undefined ? hints.has(port) : session.startsWith(AGENT_SESSION_PREFIX) || session.startsWith(JOB_SESSION_PREFIX)) {
            // A port a handed job last held says nothing about a listener in a terminal of the owner's own.
            claims.set(listener, { uncertain: true });
        }
    }
    return { claims, handed, portsOf };
};
