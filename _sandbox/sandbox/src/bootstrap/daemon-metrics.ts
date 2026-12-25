import { gitCommandLabel, observeGitCommands, observeStaleLocks } from "@intentic/base/git";
import { waitingParentIds } from "../agent/subagents/waiting/subagent-waits.js";
import { parentsAwaitingRuns } from "../agent/subagents/workflows/script-runs.js";
import { liveTurnConversations, turnRunMetrics } from "../conversations/actor/conversation-holdings.js";
import { browserSessionMetrics } from "../browser/sessions/browser-sessions.js";
import { archiveLines } from "../logs/log-files.js";
import { createAgentEnvelope, fileAgentEnvelope } from "../system/resources/agent-envelope.js";
import { startHeapHolders } from "../system/resources/loop/heap-holders.js";
import { startResourceMetrics } from "../system/resources/resource-metrics.js";
import type { BootPhase } from "./boot-phase.js";

// The resource series reads back into nothing it measures, but one thing: what each agent turn held each minute teaches the
// memory gate what the next one is expected to grow to (agent-envelope.ts), and every agent turn live here holds that
// as its lease (workload/leases/agent-leases.ts). Wired here, above both the workload budget and the conversations it counts.
export const startDaemonMetrics = ({ config, logger, services, shutdown }: BootPhase): void => {
    const envelope = config.historyRoot === "" ? createAgentEnvelope() : fileAgentEnvelope(config.historyRoot);
    const liveHere = (): ReadonlySet<string> => new Set(liveTurnConversations(services.conversations).map((run) => run.conversationId));
    // A parent parked in `subagents.wait`, or on a fan-out's `waitSeconds`, runs no commands until a child returns: its
    // actual RSS is already counted in `reading.usedBytes`, so holding a full growth lease for it only starves the
    // children it is waiting on.
    const leasingHere = (): ReadonlySet<string> => {
        const waiting = new Set([...waitingParentIds(services.conversations), ...parentsAwaitingRuns(services.conversations)]);
        const active = new Set<string>();
        for (const id of liveHere()) {
            if (!waiting.has(id)) {
                active.add(id);
            }
        }
        return active;
    };
    services.answerToLeases(() => {
        const { bytes, learnedFrom } = envelope.envelope();
        return { envelopeBytes: bytes, learnedFrom, agents: envelope.footprints(leasingHere()) };
    });
    const resourceMetrics = startResourceMetrics({
        historyRoot: config.historyRoot,
        logger,
        onProcesses: (processes) => envelope.observe(processes, liveHere(), Date.now()),
        room: () => services.resources.snapshot(),
        archive: archiveLines,
        owners: () => ({
            ...services.resourceOwners(),
            turnRuns: turnRunMetrics(services.conversations),
            browserSessions: browserSessionMetrics(),
            reaper: services.reaper.metrics(),
            invariants: { violations: services.invariants.violations().length },
        }),
    });
    shutdown.push(() => resourceMetrics.stop());

    // The samples say how big the heap is; this names the code that allocated what it still holds, each hour.
    const heapHolders = startHeapHolders(logger, config.historyRoot);
    shutdown.push(() => heapHolders.stop());

    // A lock git's own retry found stale and removed (@intentic/base/git locks.ts), said in the daemon's log, not the console.
    observeStaleLocks(({ path, ageMs }) =>
        logger.warn({ path, ageMinutes: Math.round(ageMs / 60_000) }, "git: removed a stale lock no git process held"),
    );

    // Named by its label, never its raw args: perf.jsonl outlives the command, and a `-c` value can be a credential.
    observeGitCommands(({ dir, args, ms, execMs, attempts, failed, forked, queueDepth }) => {
        const fields = {
            git: gitCommandLabel(args),
            repo: dir.startsWith(services.workspace.root) ? dir.slice(services.workspace.root.length + 1) || "root" : dir,
            ...(attempts > 1 ? { lockRetries: attempts - 1 } : {}),
            // Recorded only when false: a direct exec pays a page-table copy.
            ...(forked ? {} : { forked: false }),
            ...(queueDepth > 0 ? { queueDepth } : {}),
        };
        services.perf.record("git.run", ms, { ...fields, execMs: Math.round(execMs) }, failed);
        // Never negative: the two clocks are read across an IPC hop.
        services.perf.record("git.run.wait", Math.max(0, ms - execMs), fields, failed);
    });
};
