import { readdir } from "node:fs/promises";
import { loadavg } from "node:os";
import { join } from "node:path";
import { monitorEventLoopDelay, performance, PerformanceObserver } from "node:perf_hooks";
import { getHeapSpaceStatistics, getHeapStatistics } from "node:v8";
import { PROCESS_ROLES, type ProcessRole } from "@intentic/sandbox-contract/schemas/metrics";
import { startPeriodic } from "@intentic/base/async";
import { gitRunCallers, gitRunCounts, gitSpawnStats } from "@intentic/base/git";
import type { Logger } from "pino";
import { logsRoot } from "../../seams/logs-root.js";
import { lineLog } from "../../store/open-document.js";
import { flatKeyed, readCgroup, readText } from "./cgroup.js";
import { type KnownProcess, knownOf, type OomDetector, startDaemonOomDetector } from "./cgroup-oom.js";
import { MEMORY_KILLS_FILE } from "./memory-records.js";
import { countedAs, scanProcesses, type ScannedProcess } from "./process-scan.js";
import { parseProcStatus, type ParsedProcStatus } from "./proc-stat.js";
import { readStatuses } from "./proc/proc-table.js";
import { type OwnerSummary, ownerSums, type TopProcess, topProcesses, unstampedNews } from "./process-summaries.js";
import type { DetachedKind } from "../../seams/workload-stamp.js";
import { queueSnapshot } from "./queue/queue-slots.js";
import { holdWarnSeconds, SHIPPED_HEAVY_COMMANDS } from "@intentic/constants/heavy-rules";

// Durable, one-line-per-minute account of the sandbox's resources: what was growing before an event-loop stall,
// including healthy periods with no warning. Stored under the logs tree's retention and /logs/file access policy.

const SAMPLE_INTERVAL_MS = 60_000;
export const RESOURCE_METRICS_FILE = "resource-metrics.jsonl";

// The series caps itself, cut under the same queue as its appends, so a cut never loses a sample written beside it; the
// logs prune leaves it alone. What a cut drops, some nine hours of samples, is handed to `archive`, which keeps it
// compressed for the week the diagnostics read back (logs/log-files.ts ARCHIVED): a sample had grown to 12 KB, and the
// 40 MB kept here uncompressed before held two days of them.
const SERIES_CAP = { overBytes: 6_000_000, keepBytes: 1_000_000 };

export interface ProcessRow {
    readonly pid: number;
    readonly ppid: number;
    // The kernel's comm: an executable's basename, 15 characters, and "MainThread" for every node process.
    readonly name: string;
    readonly program: string | undefined;
    readonly role: ProcessRole;
    readonly rssBytes: number;
    readonly swapBytes: number;
    readonly threads: number;
    readonly cpuTicks: number;
    // Whose it is (the INTENTIC_TURN_OWNER stamp: a conversation id, `daemon` or `one-shot`) and the background job it is
    // part of (process-scan.ts), so a peak is attributable after the fact; both absent for work nobody stamped.
    readonly owner?: string | undefined;
    readonly jobId?: string | undefined;
    // The daemon's detached kind it was started as: an unowned one of the sandbox's own kinds is shared work, not a gap.
    readonly detached?: DetachedKind | undefined;
    // What the OOM detector names a victim by once it is gone (cgroup-oom.ts): never written to the minute log.
    readonly pgrp?: number;
    readonly argv?: string | undefined;
    readonly rssHighWaterBytes?: number;
    readonly startTimeTicks?: number | undefined;
    // Covered by the heavy-command queue, which prices it (process-scan.ts `queued`).
    readonly queued?: boolean | undefined;
}

// Swap and thread count are in /proc/<pid>/status, read in sliced batches via readStatuses instead of 400+ concurrent
// threadpool jobs; one gone since the scan is not a row.
const rowOf = (scanned: ScannedProcess, status: ParsedProcStatus | undefined): ProcessRow | undefined => {
    const { pid, ppid, pgrp, comm, program, role, cpuTicks, jobId, argv, startTimeTicks, queued } = scanned;
    if (status === undefined || cpuTicks === undefined) {
        return undefined;
    }
    const { owner, detached } = countedAs(scanned);
    const { rssBytes, swapBytes, threads, rssHighWaterBytes } = status;
    return {
        pid,
        ppid,
        name: comm,
        program,
        role,
        rssBytes,
        swapBytes,
        threads,
        cpuTicks,
        owner,
        jobId,
        detached,
        pgrp,
        argv,
        rssHighWaterBytes,
        startTimeTicks,
        queued,
    };
};

interface ProcessSummary {
    count: number;
    rssBytes: number;
    swapBytes: number;
    threads: number;
    cpuTicksSincePreviousSample: number;
}

const emptyProcessSummary = (): ProcessSummary => ({ count: 0, rssBytes: 0, swapBytes: 0, threads: 0, cpuTicksSincePreviousSample: 0 });

type ProcessCpu = Pick<ProcessRow, "startTimeTicks" | "cpuTicks">;

export const cpuTicksSince = (row: ProcessCpu, previous?: ProcessCpu): number =>
    row.startTimeTicks === undefined || previous?.startTimeTicks !== row.startTimeTicks ? 0 : Math.max(0, row.cpuTicks - previous.cpuTicks);

const addProcess = (summary: ProcessSummary, row: ProcessRow, ticks: number): void => {
    summary.count += 1;
    summary.rssBytes += row.rssBytes;
    summary.swapBytes += row.swapBytes;
    summary.threads += row.threads;
    summary.cpuTicksSincePreviousSample += ticks;
};

const descendantsOf = (rows: readonly ProcessRow[], parentPid: number): ReadonlySet<number> => {
    const byPid = new Map(rows.map((row) => [row.pid, row]));
    const descendants = new Set<number>();
    for (const row of rows) {
        const seen = new Set<number>();
        let parent = row.ppid;
        while (parent > 0 && !seen.has(parent)) {
            if (parent === parentPid) {
                descendants.add(row.pid);
                break;
            }
            seen.add(parent);
            parent = byPid.get(parent)?.ppid ?? 0;
        }
    }
    return descendants;
};

const processSnapshot = async (
    scanned: readonly ScannedProcess[],
    previousCpu: ReadonlyMap<number, ProcessCpu>,
): Promise<{
    readonly total: ProcessSummary;
    readonly descendants: ProcessSummary;
    readonly byRole: Record<ProcessRole, ProcessSummary>;
    readonly byOwner: Record<string, OwnerSummary>;
    readonly top: TopProcess[];
    readonly cpuByPid: ReadonlyMap<number, ProcessCpu>;
    readonly rows: readonly ProcessRow[];
}> => {
    const statuses = await readStatuses(scanned.map((entry) => entry.pid));
    const rows = scanned.map((entry) => rowOf(entry, statuses.get(entry.pid))).filter((row) => row !== undefined);
    const descendantPids = descendantsOf(rows, process.pid);
    const total = emptyProcessSummary();
    const descendants = emptyProcessSummary();
    const byRole = Object.fromEntries(PROCESS_ROLES.map((role) => [role, emptyProcessSummary()])) as Record<ProcessRole, ProcessSummary>;
    for (const row of rows) {
        const ticks = cpuTicksSince(row, previousCpu.get(row.pid));
        addProcess(total, row, ticks);
        addProcess(byRole[row.role], row, ticks);
        if (descendantPids.has(row.pid)) {
            addProcess(descendants, row, ticks);
        }
    }
    return {
        total,
        descendants,
        byRole,
        byOwner: ownerSums(rows),
        top: topProcesses(rows),
        cpuByPid: new Map(rows.map((row) => [row.pid, { startTimeTicks: row.startTimeTicks, cpuTicks: row.cpuTicks }])),
        rows,
    };
};

const activeResources = (): Record<string, number> => {
    const counts: Record<string, number> = {};
    for (const resource of process.getActiveResourcesInfo()) {
        counts[resource] = (counts[resource] ?? 0) + 1;
    }
    return Object.fromEntries(Object.entries(counts).toSorted(([left], [right]) => left.localeCompare(right)));
};

const systemSnapshot = async (): Promise<Readonly<Record<"memory" | "cgroup" | "pressure" | "loadAverage", unknown>>> => {
    const [meminfo, cgroup] = await Promise.all([readText("/proc/meminfo"), readCgroup()]);
    const memoryFields = flatKeyed(meminfo?.replaceAll(/\s+kB$/gmu, ""));
    return {
        // The host's, which the cgroup's own figures sit inside.
        memory: {
            totalBytes: (memoryFields["MemTotal"] ?? 0) * 1024,
            availableBytes: (memoryFields["MemAvailable"] ?? 0) * 1024,
            swapTotalBytes: (memoryFields["SwapTotal"] ?? 0) * 1024,
            swapFreeBytes: (memoryFields["SwapFree"] ?? 0) * 1024,
        },
        cgroup: {
            memoryCurrentBytes: cgroup.memoryBytes,
            workingSetBytes: cgroup.workingSetBytes,
            memoryLimitBytes: cgroup.memoryLimitBytes,
            swapCurrentBytes: cgroup.swapBytes,
            swapLimitBytes: cgroup.swapLimitBytes,
            ...Object.fromEntries(Object.entries(cgroup.memoryEvents).map(([key, value]) => [`event_${key}`, value])),
        },
        pressure: cgroup.pressure,
        loadAverage: loadavg(),
    };
};

const finiteMs = (nanoseconds: number): number => (Number.isFinite(nanoseconds) ? Math.round(nanoseconds / 1e3) / 1e3 : 0);

// V8's own account of the daemon's heap, by space: what grew when the resident figure did.
const v8Snapshot = () => {
    const heap = getHeapStatistics();
    return {
        heapSizeLimitBytes: heap.heap_size_limit,
        totalAvailableBytes: heap.total_available_size,
        mallocedMemoryBytes: heap.malloced_memory,
        peakMallocedMemoryBytes: heap.peak_malloced_memory,
        externalMemoryBytes: heap.external_memory,
        nativeContexts: heap.number_of_native_contexts,
        detachedContexts: heap.number_of_detached_contexts,
        globalHandles: heap.total_global_handles_size,
        usedGlobalHandles: heap.used_global_handles_size,
        spaces: Object.fromEntries(
            getHeapSpaceStatistics().map((space) => [
                space.space_name,
                {
                    sizeBytes: space.space_size,
                    usedBytes: space.space_used_size,
                    availableBytes: space.space_available_size,
                    physicalBytes: space.physical_space_size,
                },
            ]),
        ),
    };
};

/** What each count grew by since `before`, the ones that did not left out. */
export const countsSince = (now: Readonly<Record<string, number>>, before: Readonly<Record<string, number>>): Record<string, number> =>
    Object.fromEntries(
        Object.entries(now).flatMap(([name, count]) => {
            const grew = count - (before[name] ?? 0);
            return grew > 0 ? [[name, grew]] : [];
        }),
    );

export interface ResourceSnapshot {
    readonly schema: 2;
    readonly at: string;
    readonly uptimeSeconds: number;
    readonly window: unknown;
    readonly daemon: unknown;
    readonly system: unknown;
    readonly processes: unknown;
    // Per pool: slots, how many are taken, the oldest holder's age and who it is (queue-slots.ts QueuePoolSummary). A pool
    // at its limit is ordinary; one whose oldest holder keeps climbing between samples is a command not coming back.
    readonly queue: Readonly<Record<string, unknown>>;
    readonly owners: Readonly<Record<string, unknown>>;
}

export interface ResourceSampler {
    readonly sample: () => Promise<ResourceSnapshot>;
    readonly stop: () => void;
    // Every process the last sample scanned, for the OOM detector; absent from a sampler that scans none.
    readonly processes?: () => readonly KnownProcess[];
}

const createResourceSampler = (
    owners: () => Readonly<Record<string, unknown>> = () => ({}),
    room: () => Promise<unknown> = async () => undefined,
): ResourceSampler => {
    const loopDelay = monitorEventLoopDelay({ resolution: 20 });
    loopDelay.enable();
    let gcCount = 0;
    let gcTotalMs = 0;
    let gcMaxMs = 0;
    const gcObserver = new PerformanceObserver((entries) => {
        for (const entry of entries.getEntries()) {
            gcCount += 1;
            gcTotalMs += entry.duration;
            gcMaxMs = Math.max(gcMaxMs, entry.duration);
        }
    });
    gcObserver.observe({ entryTypes: ["gc"] });

    // The first window opens at process start (performance.now()'s origin): opened here, it lasted ~1 ms and read 125-140%.
    let lastCpu: NodeJS.CpuUsage = { user: 0, system: 0 };
    let lastUsage = process.resourceUsage();
    let lastElu = performance.eventLoopUtilization();
    let lastAt = 0;
    let previousProcessCpu: ReadonlyMap<number, ProcessCpu> = new Map();
    let lastProcesses: readonly KnownProcess[] = [];
    let lastGitCallers: Readonly<Record<string, number>> = {};

    const sample = async (): Promise<ResourceSnapshot> => {
        const now = performance.now();
        const cpu = process.cpuUsage(lastCpu);
        lastCpu = process.cpuUsage();
        const usage = process.resourceUsage();
        const eluNow = performance.eventLoopUtilization();
        const elu = performance.eventLoopUtilization(eluNow, lastElu);
        lastElu = eluNow;
        const elapsedMs = now - lastAt;
        lastAt = now;
        const processMemory = process.memoryUsage();
        const eventLoop = {
            utilization: Math.round(elu.utilization * 10_000) / 10_000,
            activeMs: Math.round(elu.active),
            idleMs: Math.round(elu.idle),
            delayMeanMs: finiteMs(loopDelay.mean),
            delayMaxMs: finiteMs(loopDelay.max),
            delayP50Ms: finiteMs(loopDelay.percentile(50)),
            delayP95Ms: finiteMs(loopDelay.percentile(95)),
            delayP99Ms: finiteMs(loopDelay.percentile(99)),
        };
        const gc = { count: gcCount, totalMs: Math.round(gcTotalMs * 1000) / 1000, maxMs: Math.round(gcMaxMs * 1000) / 1000 };
        const faults = {
            minor: usage.minorPageFault - lastUsage.minorPageFault,
            major: usage.majorPageFault - lastUsage.majorPageFault,
            fsRead: usage.fsRead - lastUsage.fsRead,
            fsWrite: usage.fsWrite - lastUsage.fsWrite,
            voluntaryContextSwitches: usage.voluntaryContextSwitches - lastUsage.voluntaryContextSwitches,
            involuntaryContextSwitches: usage.involuntaryContextSwitches - lastUsage.involuntaryContextSwitches,
        };
        lastUsage = usage;
        loopDelay.reset();
        gcCount = 0;
        gcTotalMs = 0;
        gcMaxMs = 0;
        const callersNow = gitRunCallers();
        const gitCallers = countsSince(callersNow, lastGitCallers);
        lastGitCallers = callersNow;
        const selfStatusPromise = readText("/proc/self/status").then((text) => (text === undefined ? undefined : parseProcStatus(text)));
        const openFdsPromise = readdir("/proc/self/fd")
            .then((entries) => entries.length)
            .catch(() => undefined);
        const processesPromise = scanProcesses(process.pid).then((scanned) => processSnapshot(scanned, previousProcessCpu));
        const [selfStatus, openFds, processes, system, queue, roomNow] = await Promise.all([
            selfStatusPromise,
            openFdsPromise,
            processesPromise,
            systemSnapshot(),
            queueSnapshot(),
            room(),
        ]);
        previousProcessCpu = processes.cpuByPid;
        lastProcesses = processes.rows.map(knownOf);
        return {
            schema: 2,
            at: new Date().toISOString(),
            uptimeSeconds: Math.round(process.uptime()),
            window: {
                elapsedMs: Math.round(elapsedMs),
                cpu: {
                    userMs: Math.round(cpu.user / 1000),
                    systemMs: Math.round(cpu.system / 1000),
                    utilizationPercent: elapsedMs <= 0 ? 0 : Math.round(((cpu.user + cpu.system) / 1000 / elapsedMs) * 10_000) / 100,
                },
                eventLoop,
                gc,
                faults,
                // Git runs by the operation that asked for them (perf spans, HTTP routes; "unlabelled" for the rest), so a
                // rate of git has a reason beside it. Only the callers of this window: the table of every caller since boot
                // was half of each sample.
                gitCallers,
            },
            daemon: {
                pid: process.pid,
                memory: {
                    rssBytes: processMemory.rss,
                    heapUsedBytes: processMemory.heapUsed,
                    heapTotalBytes: processMemory.heapTotal,
                    externalBytes: processMemory.external,
                    arrayBuffersBytes: processMemory.arrayBuffers,
                    rssHighWaterBytes: selfStatus?.rssHighWaterBytes,
                    rssAnonymousBytes: selfStatus?.rssAnonymousBytes,
                    rssFileBytes: selfStatus?.rssFileBytes,
                    rssSharedBytes: selfStatus?.rssSharedBytes,
                    swapBytes: selfStatus?.swapBytes,
                },
                v8: v8Snapshot(),
                handles: { openFds, threads: selfStatus?.threads, activeResources: activeResources() },
                // queuedBulk > 0 means checkouts are queued, not slow; byRole.git only counts running processes.
                gitSpawn: gitSpawnStats(),
                // Cumulative since boot, by subcommand; a rate is the difference between two samples.
                gitRuns: gitRunCounts(),
            },
            // The resource budget's own snapshot beside the raw figures: the limit, used, free and stall every admission
            // was judged by, so the log reads what the gate saw.
            system: { ...(system as Record<string, unknown>), room: roomNow },
            processes: { total: processes.total, descendants: processes.descendants, byRole: processes.byRole, byOwner: processes.byOwner, top: processes.top },
            queue,
            owners: owners(),
        };
    };

    return {
        sample,
        stop: () => {
            loopDelay.disable();
            gcObserver.disconnect();
        },
        processes: () => lastProcesses,
    };
};

interface ResourceMetrics {
    readonly sample: () => Promise<void>;
    readonly stop: () => void;
}

interface ResourceMetricsOptions {
    readonly historyRoot: string;
    readonly logger: Pick<Logger, "warn" | "error">;
    readonly owners?: () => Readonly<Record<string, unknown>>;
    // The resource budget's snapshot (workload/resource-budget.ts), logged as `system.room`.
    readonly room?: () => Promise<unknown>;
    // Keeps the samples a cut of the series at `path` drops; absent, they are gone.
    readonly archive?: (path: string, lines: Buffer) => Promise<void>;
    readonly sampler?: ResourceSampler;
    // Names what the workload leaf's OOM killed on each sample (cgroup-oom.ts). The daemon's own, reading the kernel's log
    // and appending to memory-kills.jsonl, where no sampler is supplied; none beside a supplied one unless given.
    readonly oom?: OomDetector;
    // Each minute's processes, for what learns from them (agent-envelope.ts); its failure never costs the sample.
    readonly onProcesses?: (processes: readonly KnownProcess[]) => Promise<void>;
}

// OOM alarm: logged at error the moment a kill is observed. Reported as a delta since the raw counter is cumulative;
// the first sample after a restart has nothing to diff and is skipped.
const OOM_EVENTS = ["event_oom_kill", "event_oom_group_kill"] as const;

// When a slot holder becomes worth a line in the log: half of what its own rule lets it hold (holdWarnSeconds), so a
// stuck command is named while there is still as long again before the ceiling takes the slot back by force. A holder
// whose limit cannot be read (a queue-run older than the stamp) is judged by the shipped limit; one allowed to hold
// forever is never a warning.
const warnAfterSeconds = (holder: unknown): number | undefined => {
    const own = numberAt(holder, ["maxHoldSeconds"]);
    return holdWarnSeconds(own ?? SHIPPED_HEAVY_COMMANDS.maxHoldSeconds);
};

const valueAt = (source: unknown, path: readonly string[]): unknown =>
    path.reduce<unknown>((held, key) => (held !== null && typeof held === "object" ? (held as Record<string, unknown>)[key] : undefined), source);

const numberAt = (source: unknown, path: readonly string[]): number | undefined => {
    const value = valueAt(source, path);
    return typeof value === "number" && Number.isFinite(value) ? value : undefined;
};

const roleCounts = (snapshot: ResourceSnapshot): Record<string, number> => {
    const byRole = ((snapshot.processes as Record<string, unknown> | undefined)?.["byRole"] ?? {}) as Record<string, unknown>;
    return Object.fromEntries(
        Object.entries(byRole).flatMap(([role, summary]) => {
            const count = numberAt(summary, ["count"]);
            return count === undefined ? [] : [[role, count]];
        }),
    );
};

// Kills between two samples, with which roles shrank; undefined when nothing was killed.
const oomSinceSample = (
    previous: ResourceSnapshot,
    current: ResourceSnapshot,
): { readonly kills: Record<string, number>; readonly lostByRole: Record<string, number> } | undefined => {
    const kills = Object.fromEntries(
        OOM_EVENTS.flatMap((event) => {
            const was = numberAt(previous, ["system", "cgroup", event]);
            const now = numberAt(current, ["system", "cgroup", event]);
            return was === undefined || now === undefined || now <= was ? [] : [[event, now - was]];
        }),
    );
    if (Object.keys(kills).length === 0) {
        return undefined;
    }
    const before = roleCounts(previous);
    const after = roleCounts(current);
    const lostByRole = Object.fromEntries(
        Object.entries(before).flatMap(([role, count]) => {
            const lost = count - (after[role] ?? 0);
            return lost > 0 ? [[role, lost]] : [];
        }),
    );
    return { kills, lostByRole };
};

// Pools whose oldest holder has been in place too long. Reads the sample rather than the queue directly, so the line
// in the log and the line on disk can never disagree about what was held.
export const longHeldPools = (snapshot: ResourceSnapshot): { readonly pool: string; readonly heldSeconds: number; readonly holder: unknown }[] =>
    Object.entries(snapshot.queue).flatMap(([pool, summary]) => {
        const longest = numberAt(summary, ["longestHoldSeconds"]);
        const holder = valueAt(summary, ["longestHolder"]);
        const threshold = warnAfterSeconds(holder);
        return longest === undefined || threshold === undefined || longest < threshold ? [] : [{ pool, heldSeconds: longest, holder }];
    });

export const startResourceMetrics = ({
    historyRoot,
    logger,
    owners = () => ({}),
    room,
    archive,
    sampler: suppliedSampler,
    oom: suppliedOom,
    onProcesses,
}: ResourceMetricsOptions): ResourceMetrics => {
    if (historyRoot === "") {
        return { sample: async () => {}, stop: () => suppliedSampler?.stop() };
    }
    const sampler = suppliedSampler ?? createResourceSampler(owners, room);
    const ownOom = suppliedSampler === undefined && suppliedOom === undefined ? startDaemonOomDetector(join(logsRoot(historyRoot), MEMORY_KILLS_FILE), logger) : undefined;
    const oom = suppliedOom ?? ownOom?.detector;
    let inFlight: Promise<void> | undefined;
    let persistenceFailed = false;
    let oomFailed = false;
    // Previous sample for the OOM diff, held in memory: a restart has nothing to compare against, on purpose.
    let previous: ResourceSnapshot | undefined;
    // Pools already reported as stuck, so the warning fires on the edge and not every minute the slot stays held.
    let warnedPools = new Set<string>();
    // Programs already named as unstamped this run: each is said once (process-summaries.ts unstampedNews).
    const unstampedSaid = new Set<string>();
    const path = join(logsRoot(historyRoot), RESOURCE_METRICS_FILE);
    const series = lineLog(path, { cap: { ...SERIES_CAP, ...(archive === undefined ? {} : { dropped: (lines: Buffer) => archive(path, lines) }) } });
    const sample = (): Promise<void> => {
        if (inFlight !== undefined) {
            return inFlight;
        }
        inFlight = (async () => {
            const snapshot = await sampler.sample();
            await series.append(JSON.stringify(snapshot));
            persistenceFailed = false;
            // Persisted before diffing, so the record on disk doesn't depend on the alarm firing.
            const killed = previous === undefined ? undefined : oomSinceSample(previous, snapshot);
            previous = snapshot;
            // Whom the kernel killed and whose it was, recorded where the conversation that owned it is told
            // (memory-kills.jsonl); its own failure is said once, like the series', and never costs the sample.
            await oom?.observe(sampler.processes?.() ?? []).catch((error: Error) => {
                if (!oomFailed) {
                    oomFailed = true;
                    logger.warn({ err: error }, "resource metrics: a kill in the workload cgroup could not be named or recorded");
                }
            });
            await onProcesses?.(sampler.processes?.() ?? []).catch((error: Error) => {
                logger.warn({ err: error }, "resource metrics: the agents' footprints could not be learned from this sample");
            });
            // What no stamp names counts on /agents as nobody's; the programs are named here once, so a spawner that does
            // not stamp its work is found in the log rather than as a figure nobody can trace (2026-12-15: three compilers).
            const unstamped = unstampedNews(sampler.processes?.() ?? [], unstampedSaid);
            if (unstamped.length > 0) {
                logger.warn({ programs: unstamped, at: snapshot.at }, "processes no conversation's stamp names: /agents counts them as unstamped");
            }
            if (killed !== undefined) {
                logger.error(
                    { ...killed.kills, lostByRole: killed.lostByRole, at: snapshot.at },
                    "the kernel killed processes in this container for running out of memory",
                );
            }
            // Once per spell, per pool: a command that legitimately runs an hour is one line, not sixty. A pool
            // drops out of the set when its oldest holder goes, so the next stuck one is reported again.
            const longHeld = longHeldPools(snapshot);
            for (const held of longHeld) {
                if (!warnedPools.has(held.pool)) {
                    logger.warn(
                        { pool: held.pool, heldSeconds: held.heldSeconds, holder: held.holder, at: snapshot.at },
                        "a heavy-command queue slot has been held without finishing; the pool is short by one until it ends",
                    );
                }
            }
            warnedPools = new Set(longHeld.map((held) => held.pool));
        })()
            .catch((error: unknown) => {
                // One warning per failure spell, so a dead history volume doesn't spam the daemon log every minute.
                if (!persistenceFailed) {
                    persistenceFailed = true;
                    logger.warn({ err: error, path }, "resource metrics could not be collected or persisted");
                }
            })
            .finally(() => {
                inFlight = undefined;
            });
        return inFlight;
    };
    // allow(product-polling): the minute resource series: memory, CPU and PSI readings have no push, and the series is a record over time.
    const loop = startPeriodic({ warmupMs: 0, everyMs: SAMPLE_INTERVAL_MS, run: sample });
    return {
        sample,
        stop: () => {
            loop.dispose();
            sampler.stop();
            ownOom?.stop();
        },
    };
};
