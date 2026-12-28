import { statfs } from "node:fs/promises";
import { availableParallelism, freemem, loadavg, totalmem } from "node:os";
import { performance } from "node:perf_hooks";
import { mapPool } from "@intentic/base/async";
import { cachedAsync } from "@intentic/base/held";
import { countedBytesOf, swapFullOf } from "@intentic/constants/memory-room";
import type {
    DaemonUsage,
    ProcessRole,
    SandboxMetrics,
    SandboxUsage,
    SessionMetrics,
    UnattributedMetrics,
    UnstampedProgram,
} from "@intentic/sandbox-contract/schemas/metrics";
import type { DetachedKind } from "../../seams/workload-stamp.js";
import { opt } from "../../opt.js";
import { type CgroupReading, readCgroup, readText } from "./cgroup.js";
import { parseProcStatus } from "./proc-stat.js";
import { readStatuses } from "./proc/proc-table.js";
import { countedAs, createProcessScanner, listPids, type ProcSource, type ProcUnits, procUnits, scanProcesses, type ScannedProcess } from "./process-scan.js";
import { attributionOf } from "./process-summaries.js";
import type { BudgetSnapshot, ResourceBudget } from "../../workload/resource-budget.js";

// GET /system/metrics: CPU and memory per conversation, per kind of process, and for the sandbox. Runs only inside a
// request and holds no timer; between requests it keeps the counters the next CPU figure is measured from, and what
// each live process was found to be, which is read once in the process's life.

// Requests closer together than this share one reading, so several open boards cost what one does.
const REUSE_MS = 1_000;
// A baseline older than this would average a spell nobody watched, so the reading after it carries no CPU figures.
const BASELINE_MAX_AGE_MS = 10_000;

// Where the baseline keeps the shared and unstamped processes' ticks, and each kind of work's, beside each
// conversation's: no conversation id starts with a NUL.
const SHARED_KEY = "\0shared";
const UNSTAMPED_KEY = "\0unstamped";
const roleKey = (role: ProcessRole): string => `\0role:${role}`;

// How many unstamped programs a reading names.
const UNSTAMPED_PROGRAMS = 8;
// procfs reads in flight at once, as the scan's own.
const STATUS_CONCURRENCY = 8;

export interface ProcessSample {
    readonly owner: string | undefined;
    readonly role: ProcessRole;
    readonly rssBytes: number;
    // Swapped out (VmSwap): resident plus swapped is what it holds, the one memory figure (process-summaries.ts ranks by it).
    readonly swapBytes: number;
    // Its own CPU plus what it collected from children it reaped, in clock ticks, so a finished command stays counted.
    readonly ticks: number;
    // What it is by name alone, for the unstamped list: the scan's program word, else the kernel's comm. Never argv.
    readonly program: string;
    // The daemon's detached kind it was started as, which makes an unowned one the sandbox's own (attributionOf).
    readonly detached?: DetachedKind | undefined;
}

export interface DaemonReading {
    readonly pid: number;
    readonly rssBytes: number;
    readonly heapUsedBytes: number;
    // User plus system CPU of every daemon thread, in microseconds.
    readonly cpuMicros: number;
    // Event-loop time since start, busy and idle, in milliseconds.
    readonly loopActiveMs: number;
    readonly loopIdleMs: number;
}

export interface MachineReading {
    // Cores this process may be scheduled on: the affinity mask, which a cpuset narrows and a CPU quota does not.
    readonly cores: number;
    readonly totalMemoryBytes: number;
    readonly freeMemoryBytes: number;
    readonly loadAverage: readonly [number, number, number];
}

export interface DiskReading {
    readonly usedBytes: number;
    readonly totalBytes: number;
}

// Everything a reading touches outside this module: the real procfs, cgroup and process unless a test hands in a fake.
export interface LiveMetricsSource extends ProcSource {
    readonly disk: (path: string) => Promise<DiskReading | undefined>;
    readonly units: () => Promise<ProcUnits>;
    readonly daemon: () => DaemonReading;
    readonly machine: () => MachineReading;
    // Epoch milliseconds.
    readonly now: () => number;
}

const procSource = (): LiveMetricsSource => ({
    listPids,
    readText,
    disk: (path) =>
        statfs(path)
            .then((volume) => ({ usedBytes: (volume.blocks - volume.bfree) * volume.bsize, totalBytes: volume.blocks * volume.bsize }))
            .catch(() => undefined),
    units: procUnits,
    daemon: () => {
        const memory = process.memoryUsage();
        const cpu = process.cpuUsage();
        const loop = performance.eventLoopUtilization();
        return {
            pid: process.pid,
            rssBytes: memory.rss,
            heapUsedBytes: memory.heapUsed,
            cpuMicros: cpu.user + cpu.system,
            loopActiveMs: loop.active,
            loopIdleMs: loop.idle,
        };
    },
    machine: () => {
        const [one = 0, five = 0, fifteen = 0] = loadavg();
        return { cores: availableParallelism(), totalMemoryBytes: totalmem(), freeMemoryBytes: freemem(), loadAverage: [one, five, fifteen] };
    },
    now: () => Date.now(),
});

interface OwnerTotal {
    processes: number;
    rssBytes: number;
    swapBytes: number;
    ticks: number;
}

interface ProcessTotals {
    // Per conversation.
    readonly owners: ReadonlyMap<string, Readonly<OwnerTotal>>;
    // The sandbox's own and nobody's (process-summaries.ts attributionOf); with the owners, every scanned process once.
    readonly shared: Readonly<OwnerTotal>;
    readonly unstamped: Readonly<OwnerTotal>;
    // The unstamped, by what they are, heaviest first.
    readonly unstampedPrograms: readonly UnstampedProgram[];
    // Every scanned process again, by what kind of work it is.
    readonly roles: ReadonlyMap<ProcessRole, Readonly<OwnerTotal>>;
    // Every scanned process's ticks, the fallback for a sandbox whose cgroup keeps no CPU counter.
    readonly ticks: number;
}

const emptyTotal = (): OwnerTotal => ({ processes: 0, rssBytes: 0, swapBytes: 0, ticks: 0 });

const add = (total: OwnerTotal, sample: ProcessSample): void => {
    total.processes += 1;
    total.rssBytes += sample.rssBytes;
    total.swapBytes += sample.swapBytes;
    total.ticks += sample.ticks;
};

const heldBytes = (group: { readonly rssBytes: number; readonly swapBytes: number }): number => group.rssBytes + group.swapBytes;

export const totalsOf = (samples: readonly ProcessSample[]): ProcessTotals => {
    const owners = new Map<string, OwnerTotal>();
    const shared = emptyTotal();
    const unstamped = emptyTotal();
    const programs = new Map<string, UnstampedProgram>();
    const roles = new Map<ProcessRole, OwnerTotal>();
    let ticks = 0;
    for (const sample of samples) {
        ticks += sample.ticks;
        const role = roles.get(sample.role) ?? emptyTotal();
        add(role, sample);
        roles.set(sample.role, role);
        const whose = attributionOf(sample.owner, sample.detached);
        if (whose.kind === "unstamped") {
            add(unstamped, sample);
            const program = programs.get(sample.program) ?? { program: sample.program, processes: 0, rssBytes: 0, swapBytes: 0 };
            programs.set(sample.program, {
                program: sample.program,
                processes: program.processes + 1,
                rssBytes: program.rssBytes + sample.rssBytes,
                swapBytes: program.swapBytes + sample.swapBytes,
            });
            continue;
        }
        if (whose.kind === "shared") {
            add(shared, sample);
            continue;
        }
        const owner = owners.get(whose.id) ?? emptyTotal();
        add(owner, sample);
        owners.set(whose.id, owner);
    }
    const unstampedPrograms = [...programs.values()].toSorted((left, right) => heldBytes(right) - heldBytes(left)).slice(0, UNSTAMPED_PROGRAMS);
    return { owners, shared, unstamped, unstampedPrograms, roles, ticks };
};

// One decimal, never negative: a counter that went backwards lost a member mid-window, which is not negative work.
const roundTenth = (value: number): number => Math.round(Math.max(0, value) * 10) / 10;

// A group's figures, its CPU the growth of its processes' ticks since the baseline's entry under `key`, children they
// reaped included; a group that did not exist at the baseline started inside the window, so all of its ticks are.
const groupOf = (
    key: string,
    total: Readonly<OwnerTotal>,
    baseline: ReadonlyMap<string, number> | undefined,
    windowMs: number | undefined,
    ticksPerSecond: number,
): SessionMetrics => ({
    processes: total.processes,
    rssBytes: total.rssBytes,
    swapBytes: total.swapBytes,
    ...(baseline === undefined || windowMs === undefined
        ? {}
        : { cpuPercent: roundTenth(((total.ticks - (baseline.get(key) ?? 0)) / ticksPerSecond / (windowMs / 1000)) * 100) }),
});

// Each conversation's processes and CPU.
export const sessionsOf = (
    totals: ProcessTotals,
    baseline: ReadonlyMap<string, number> | undefined,
    windowMs: number | undefined,
    ticksPerSecond: number,
): Record<string, SessionMetrics> =>
    Object.fromEntries([...totals.owners].map(([owner, total]) => [owner, groupOf(owner, total, baseline, windowMs, ticksPerSecond)]));

// Each kind of work's processes and CPU.
const rolesOf = (
    totals: ProcessTotals,
    baseline: ReadonlyMap<string, number> | undefined,
    windowMs: number | undefined,
    ticksPerSecond: number,
): SandboxMetrics["roles"] =>
    Object.fromEntries([...totals.roles].map(([role, total]) => [role, groupOf(roleKey(role), total, baseline, windowMs, ticksPerSecond)]));

// The daemon as one more group: its own process, which the scan leaves out.
interface DaemonHeld {
    readonly rssBytes: number;
    readonly swapBytes: number;
    readonly cpuPercent: number | undefined;
}

// What no conversation accounts for: the daemon, the shared pools, the unstamped (by program).
const unattributedOf = (
    totals: ProcessTotals,
    daemon: DaemonHeld,
    baseline: ReadonlyMap<string, number> | undefined,
    windowMs: number | undefined,
    ticksPerSecond: number,
): UnattributedMetrics => ({
    daemon: { processes: 1, rssBytes: daemon.rssBytes, swapBytes: daemon.swapBytes, ...opt("cpuPercent", daemon.cpuPercent) },
    shared: groupOf(SHARED_KEY, totals.shared, baseline, windowMs, ticksPerSecond),
    unstamped: { ...groupOf(UNSTAMPED_KEY, totals.unstamped, baseline, windowMs, ticksPerSecond), programs: [...totals.unstampedPrograms] },
});

// Every process once, the daemon included, summed from the samples themselves rather than from the groups, so that the
// groups adding up to it is a fact the tests can hold them to. Its CPU is the groups' own, added: a member that left
// mid-window takes its ticks along, which a group reads as no work rather than negative work, and the whole must agree.
const processTotalOf = (samples: readonly ProcessSample[], daemon: DaemonHeld, groups: readonly SessionMetrics[]): SessionMetrics => {
    const cpu = groups.map((group) => group.cpuPercent).filter((each) => each !== undefined);
    return {
        processes: samples.length + 1,
        rssBytes: samples.reduce((sum, sample) => sum + sample.rssBytes, daemon.rssBytes),
        swapBytes: samples.reduce((sum, sample) => sum + sample.swapBytes, daemon.swapBytes),
        ...opt("cpuPercent", cpu.length === 0 ? undefined : roundTenth(cpu.reduce((sum, each) => sum + each, 0))),
    };
};

// What one process holds, from its status (resident and swapped, read together); one gone since the scan keeps what its
// stat said and no swap. Read for every process on every reading: swap is in status alone.
const heldOf = async (source: ProcSource, entry: ScannedProcess, pageBytes: number): Promise<{ readonly rssBytes: number; readonly swapBytes: number }> => {
    const text = await source.readText(`/proc/${entry.pid}/status`);
    if (text === undefined) {
        return { rssBytes: (entry.rssPages ?? 0) * pageBytes, swapBytes: 0 };
    }
    const { rssBytes, swapBytes } = parseProcStatus(text);
    return { rssBytes, swapBytes };
};

interface SandboxUsageInput {
    readonly cgroup: CgroupReading;
    // The budget's snapshot: memory is shown exactly as the gate counts it.
    readonly room: BudgetSnapshot;
    readonly machine: MachineReading;
    readonly disk: DiskReading | undefined;
    readonly processes: number;
    // CPU the sandbox used over the window, in cores; undefined on a first reading.
    readonly coresUsed: number | undefined;
}

// Capacity is the quota where there is one, and never more than the cores the sandbox can be given. Memory is the
// budget's own figures (resource-budget.ts), so the gauge and the gate that holds a turn never disagree: the gauge's
// used is what the gate counts against the limit (resident, and swap only once swap is full), and swap is its own
// figure. The machine's stand in only where the budget can measure nothing. Measured memory.stat categories are
// separate, approximate counters: they need not sum to the budget headline sampled independently.
export const sandboxUsageOf = ({ cgroup, room, machine, disk, processes, coresUsed }: SandboxUsageInput): SandboxUsage => {
    const cores = Math.min(cgroup.cpuQuotaCores ?? Number.POSITIVE_INFINITY, machine.cores);
    const { cpu, memory, io } = cgroup.pressure;
    const { reading } = room;
    return {
        ...(coresUsed === undefined ? {} : { cpuPercent: roundTenth((coresUsed / cores) * 100) }),
        cores,
        memoryBytes: countedBytesOf(reading) ?? Math.max(0, machine.totalMemoryBytes - machine.freeMemoryBytes),
        memoryLimitBytes: reading.limitBytes ?? machine.totalMemoryBytes,
        ...(reading.usedBytes === undefined
            ? {}
            : {
                  ...(cgroup.memoryBytes === undefined || cgroup.memoryBreakdown === undefined ? {} : { memoryBreakdown: cgroup.memoryBreakdown }),
                  swapBytes: reading.swapBytes,
                  ...(reading.swapLimitBytes === undefined ? {} : { swapLimitBytes: reading.swapLimitBytes }),
                  swapFull: swapFullOf(reading),
              }),
        memoryRoom: {
            ...(room.freeBytes === undefined ? {} : { freeBytes: room.freeBytes }),
            reservedBytes: room.reservedBytes,
            personNeedBytes: room.personNeedBytes,
            stallPercent: reading.stallPercent,
            stallLimitPercent: room.stallLimitPercent,
            stallSustainedPercent: reading.stallSustainedPercent ?? 0,
            stallSustainedLimitPercent: room.stallSustainedLimitPercent,
        },
        ...(disk === undefined ? {} : { diskBytes: disk.usedBytes, diskTotalBytes: disk.totalBytes }),
        loadAverage: [...machine.loadAverage],
        machineCores: machine.cores,
        processes,
        ...(cpu === undefined || memory === undefined || io === undefined ? {} : { pressure: { cpu: cpu.some, memory: memory.some, io: io.some } }),
    };
};

export const daemonUsageOf = (now: DaemonReading, before: DaemonReading | undefined, windowMs: number | undefined): DaemonUsage => {
    const loopMs = before === undefined ? 0 : now.loopActiveMs + now.loopIdleMs - (before.loopActiveMs + before.loopIdleMs);
    return {
        rssBytes: now.rssBytes,
        heapUsedBytes: now.heapUsedBytes,
        ...(before === undefined || windowMs === undefined
            ? {}
            : { cpuPercent: roundTenth(((now.cpuMicros - before.cpuMicros) / 1000 / windowMs) * 100) }),
        ...(before === undefined || loopMs <= 0 ? {} : { eventLoopPercent: roundTenth(((now.loopActiveMs - before.loopActiveMs) / loopMs) * 100) }),
    };
};

// Counters the next reading measures CPU against, and the only thing a reading leaves behind besides identities.
interface Baseline {
    readonly at: number;
    readonly ownerTicks: ReadonlyMap<string, number>;
    readonly processTicks: number;
    readonly cgroupCpuMicros: number | undefined;
    readonly daemon: DaemonReading;
}

// Absent on a first reading, after a quiet spell, or when the clock stepped back: then there is no honest CPU figure.
const measurableFrom = (baseline: Baseline | undefined, at: number): Baseline | undefined =>
    baseline !== undefined && at > baseline.at && at - baseline.at <= BASELINE_MAX_AGE_MS ? baseline : undefined;

// CPU the sandbox used between two sets of counters, in milliseconds: the cgroup's own counter where there is one, else
// every process's, which misses whatever exited without a scanned parent reaping it.
const sandboxCpuMs = (now: Baseline, since: Baseline, ticksPerSecond: number): number =>
    now.cgroupCpuMicros !== undefined && since.cgroupCpuMicros !== undefined
        ? (now.cgroupCpuMicros - since.cgroupCpuMicros) / 1000
        : ((now.processTicks - since.processTicks) / ticksPerSecond) * 1000 + (now.daemon.cpuMicros - since.daemon.cpuMicros) / 1000;

export interface LiveMetrics {
    // A fresh reading, the one in flight, or one taken under REUSE_MS ago; never a figure measured without a request.
    readonly read: () => Promise<SandboxMetrics>;
}

export const createLiveMetrics = ({
    workspaceRoot,
    budget,
    source,
}: {
    readonly workspaceRoot: string;
    readonly budget: Pick<ResourceBudget, "snapshot">;
    // Tests can replace the clock alone or the whole host; production shares the daemon's one scanner (process-scan.ts).
    readonly source?: Partial<LiveMetricsSource>;
}): LiveMetrics => {
    const sourceOf = { ...procSource(), ...source };
    const scan = source === undefined ? scanProcesses : createProcessScanner(sourceOf);
    let baseline: Baseline | undefined;
    const readings = cachedAsync<undefined, SandboxMetrics>({ ttlMs: REUSE_MS, now: () => sourceOf.now() });

    const sample = async (): Promise<SandboxMetrics> => {
        const units = await sourceOf.units();
        const at = sourceOf.now();
        const daemon = sourceOf.daemon();
        const [scanned, cgroup, room, disk] = await Promise.all([
            scan(daemon.pid),
            readCgroup(sourceOf.readText),
            budget.snapshot(),
            sourceOf.disk(workspaceRoot),
        ]);
        // The daemon's own status beside every scanned process's: swap is read there alone, for each of them.
        // On real /proc: when the cgroup reports 0 swap bytes, every process has 0 swap and `stat`'s rssPages already
        // gives its RSS without opening 400+ status files; when swap > 0, `readStatuses` reads them in sliced batches
        // without hammering libuv's threadpool.
        const held = new Map<number, Awaited<ReturnType<typeof heldOf>>>();
        let daemonStatus: string | undefined;
        if (source === undefined && cgroup.swapBytes === 0) {
            for (const entry of scanned) {
                held.set(entry.pid, { rssBytes: (entry.rssPages ?? 0) * units.pageBytes, swapBytes: 0 });
            }
            daemonStatus = await sourceOf.readText(`/proc/${daemon.pid}/status`);
        } else if (source === undefined) {
            const [statuses, selfStatus] = await Promise.all([
                readStatuses(scanned.map((entry) => entry.pid)),
                sourceOf.readText(`/proc/${daemon.pid}/status`),
            ]);
            daemonStatus = selfStatus;
            for (const entry of scanned) {
                const status = statuses.get(entry.pid);
                held.set(
                    entry.pid,
                    status === undefined
                        ? { rssBytes: (entry.rssPages ?? 0) * units.pageBytes, swapBytes: 0 }
                        : { rssBytes: status.rssBytes, swapBytes: status.swapBytes },
                );
            }
        } else {
            const [, selfStatus] = await Promise.all([
                mapPool(scanned, STATUS_CONCURRENCY, async (entry) => {
                    held.set(entry.pid, await heldOf(sourceOf, entry, units.pageBytes));
                }),
                sourceOf.readText(`/proc/${daemon.pid}/status`),
            ]);
            daemonStatus = selfStatus;
        }
        const samples: ProcessSample[] = scanned.map((entry) => ({
            owner: countedAs(entry).owner,
            role: entry.role,
            rssBytes: held.get(entry.pid)?.rssBytes ?? 0,
            swapBytes: held.get(entry.pid)?.swapBytes ?? 0,
            ticks: (entry.cpuTicks ?? 0) + (entry.childCpuTicks ?? 0),
            program: entry.program ?? entry.comm,
            detached: countedAs(entry).detached,
        }));
        const totals = totalsOf(samples);
        const now: Baseline = {
            at,
            ownerTicks: new Map([
                ...[...totals.owners].map(([owner, total]) => [owner, total.ticks] as const),
                [SHARED_KEY, totals.shared.ticks],
                [UNSTAMPED_KEY, totals.unstamped.ticks],
                ...[...totals.roles].map(([role, total]) => [roleKey(role), total.ticks] as const),
            ]),
            processTicks: totals.ticks,
            cgroupCpuMicros: cgroup.cpuUsageMicros,
            daemon,
        };
        const since = measurableFrom(baseline, at);
        baseline = now;
        const windowMs = since === undefined ? undefined : at - since.at;
        const daemonUsage = daemonUsageOf(daemon, since?.daemon, windowMs);
        const daemonSwap = daemonStatus === undefined ? undefined : parseProcStatus(daemonStatus).swapBytes;
        const daemonHeld: DaemonHeld = { rssBytes: daemon.rssBytes, swapBytes: daemonSwap ?? 0, cpuPercent: daemonUsage.cpuPercent };
        const sessions = sessionsOf(totals, since?.ownerTicks, windowMs, units.ticksPerSecond);
        const unattributed = unattributedOf(totals, daemonHeld, since?.ownerTicks, windowMs, units.ticksPerSecond);
        return {
            at,
            ...(windowMs === undefined ? {} : { windowMs }),
            sandbox: sandboxUsageOf({
                cgroup,
                room,
                machine: sourceOf.machine(),
                disk,
                // The daemon is running too, and is the one process the scan leaves out.
                processes: samples.length + 1,
                coresUsed: since === undefined ? undefined : sandboxCpuMs(now, since, units.ticksPerSecond) / (at - since.at),
            }),
            daemon: { ...daemonUsage, ...opt("swapBytes", daemonSwap) },
            sessions,
            roles: rolesOf(totals, since?.ownerTicks, windowMs, units.ticksPerSecond),
            unattributed,
            processTotal: processTotalOf(samples, daemonHeld, [...Object.values(sessions), unattributed.daemon, unattributed.shared, unattributed.unstamped]),
        };
    };

    return {
        read: () => readings.get(undefined, sample),
    };
};
