import { readFile } from "node:fs/promises";
import type { SandboxUsage } from "@intentic/sandbox-contract/schemas/metrics";
import { opt, present } from "../../opt.js";

// The sandbox's own cgroup v2 figures, raw, for CPU, pressure and the minute log; /proc/pressure describes the host and
// stands in only where the cgroup keeps none. Whether there is room is not read here: that is the resource budget's one
// formula (@intentic/constants/memory-room).

const CGROUP = "/sys/fs/cgroup";
const PRESSURE_KINDS = ["cpu", "memory", "io"] as const;

// One procfs or cgroup file; undefined when it is gone, forbidden, or absent on this kernel.
export type ReadText = (path: string) => Promise<string | undefined>;
export const readText: ReadText = (path) => readFile(path, "utf8").catch(() => undefined);

// One PSI file reduced to avg10, in percent, of `some` (anything stalled) and `full` (everything stalled).
export interface PressureSnapshot {
    readonly some: number;
    readonly full: number;
}
export type Pressure = Readonly<Record<(typeof PRESSURE_KINDS)[number], PressureSnapshot | undefined>>;

const avg10 = (line: string | undefined): number | undefined => {
    const value = line?.match(/avg10=([0-9.]+)/)?.[1];
    return value === undefined ? undefined : Number(value);
};

export const parsePressure = (text: string): PressureSnapshot | undefined => {
    const lines = text.split("\n");
    const some = avg10(lines.find((line) => line.startsWith("some")));
    if (some === undefined) {
        return undefined;
    }
    // `full` is absent for CPU (a runnable task always makes progress on something); reported as 0.
    return { some, full: avg10(lines.find((line) => line.startsWith("full"))) ?? 0 };
};

export const readPressure = async (read: ReadText = readText): Promise<Pressure> => {
    const [cpu, memory, io] = await Promise.all(
        PRESSURE_KINDS.map(async (kind) => {
            const text = (await read(`${CGROUP}/${kind}.pressure`)) ?? (await read(`/proc/pressure/${kind}`));
            return text === undefined ? undefined : parsePressure(text);
        }),
    );
    return { cpu, memory, io };
};

// A single-number file; `max`, empty and unreadable all mean no value.
export const cgroupNumber = (text: string | undefined): number | undefined => {
    const trimmed = text?.trim() ?? "";
    return /^\d+$/u.test(trimmed) ? Number(trimmed) : undefined;
};

// Every `key value` line of a flat-keyed file (cpu.stat, memory.stat, memory.events, meminfo less its units).
export const flatKeyed = (text: string | undefined): Record<string, number> =>
    Object.fromEntries(
        (text ?? "")
            .trim()
            .split("\n")
            .map((line) => line.trim().split(/\s+/u))
            .filter((parts): parts is [string, string] => parts.length === 2 && Number.isFinite(Number(parts[1])))
            .map(([key, value]) => [key.replace(/:$/u, ""), Number(value)]),
    );

export interface CgroupReading {
    // cpu.stat's usage_usec: CPU the whole cgroup has used, in microseconds.
    readonly cpuUsageMicros: number | undefined;
    // What the quota took back since the cgroup began: scheduling periods stopped, and time stopped.
    readonly cpuThrottle: { readonly throttledMs: number; readonly throttledPeriods: number } | undefined;
    // cpu.max as cores; undefined when there is no quota.
    readonly cpuQuotaCores: number | undefined;
    // memory.current: the resident charge, file cache included and swapped pages not.
    readonly memoryBytes: number | undefined;
    // memory.current less the inactive file cache the kernel reclaims first: "memory used", the figure that meets the limit.
    readonly workingSetBytes: number | undefined;
    // memory.max; undefined when uncapped.
    readonly memoryLimitBytes: number | undefined;
    // Measured memory.stat categories, where present; independent of the budget's admission reading.
    readonly memoryBreakdown?: SandboxUsage["memoryBreakdown"];
    // memory.swap.current: anon pushed to swap, charged here and not to memory.current.
    readonly swapBytes: number | undefined;
    readonly swapLimitBytes: number | undefined;
    // memory.events' cumulative counters: oom_kill, oom_group_kill, max, high.
    readonly memoryEvents: Readonly<Record<string, number>>;
    readonly pressure: Pressure;
}

// A measured byte counter can be zero; negative, fractional or unrepresentable values are not accounting.
const memoryCounter = (value: number | undefined): number | undefined =>
    value !== undefined && Number.isSafeInteger(value) && value >= 0 ? value : undefined;

const memoryBreakdownOf = (memory: Readonly<Record<string, number>>): SandboxUsage["memoryBreakdown"] => {
    const anonymousBytes = memoryCounter(memory["anon"]);
    const fileBytes = memoryCounter(memory["file"]);
    const inactiveFileCacheBytes = memoryCounter(memory["inactive_file"]);
    const kernelBytes = memoryCounter(memory["kernel"]);
    // Counted in `file`, though no cache: it has no file behind it to be read again from, so the kernel can only swap it.
    const sharedMemoryBytes = memoryCounter(memory["shmem"]);
    const countedFileCacheBytes =
        fileBytes === undefined || inactiveFileCacheBytes === undefined
            ? undefined
            : memoryCounter(fileBytes - inactiveFileCacheBytes - (sharedMemoryBytes ?? 0));
    const breakdown = present({ anonymousBytes, sharedMemoryBytes, countedFileCacheBytes, kernelBytes, inactiveFileCacheBytes });
    return Object.keys(breakdown).length === 0 ? undefined : breakdown;
};

export const cpuCapacity = (schedulable: number, quota?: number): number => Math.min(schedulable, quota ?? Infinity);

export const readCpuQuota = async (read: ReadText = readText): Promise<number | undefined> => {
    const [quota, period] = ((await read(`${CGROUP}/cpu.max`)) ?? "").trim().split(/\s+/u);
    const cores = Number(quota) / Number(period);
    return Number.isFinite(cores) && cores > 0 ? cores : undefined;
};

/** Reads only the three cgroup memory files host reclaim checks (memory.current, memory.stat, memory.pressure). */
export const readReclaimCgroup = async (
    read: ReadText = readText,
): Promise<Pick<CgroupReading, "memoryBytes" | "memoryBreakdown"> & { readonly pressure: { readonly memory?: PressureSnapshot | undefined } }> => {
    const [current, memoryStat, memoryPressure] = await Promise.all([
        read(`${CGROUP}/memory.current`),
        read(`${CGROUP}/memory.stat`),
        read(`${CGROUP}/memory.pressure`).then((text) => text ?? read("/proc/pressure/memory")),
    ]);
    return {
        memoryBytes: cgroupNumber(current),
        ...opt("memoryBreakdown", memoryBreakdownOf(flatKeyed(memoryStat))),
        pressure: { memory: memoryPressure === undefined ? undefined : parsePressure(memoryPressure) },
    };
};

/** Reads only memory.current, for measuring cgroup bytes right after a reclaim write. */
export const readCgroupMemoryBytes = async (read: ReadText = readText): Promise<number | undefined> => cgroupNumber(await read(`${CGROUP}/memory.current`));

export const readCgroup = async (read: ReadText = readText): Promise<CgroupReading> => {
    const [cpuStat, cpuQuotaCores, current, max, memoryStat, swap, swapMax, events, pressure] = await Promise.all([
        read(`${CGROUP}/cpu.stat`),
        readCpuQuota(read),
        read(`${CGROUP}/memory.current`),
        read(`${CGROUP}/memory.max`),
        read(`${CGROUP}/memory.stat`),
        read(`${CGROUP}/memory.swap.current`),
        read(`${CGROUP}/memory.swap.max`),
        read(`${CGROUP}/memory.events`),
        readPressure(read),
    ]);
    const cpu = flatKeyed(cpuStat);
    const throttledUsec = cpu["throttled_usec"];
    const throttledPeriods = cpu["nr_throttled"];
    const memoryBytes = cgroupNumber(current);
    const memory = flatKeyed(memoryStat);
    return {
        cpuUsageMicros: cpu["usage_usec"],
        cpuThrottle:
            throttledUsec === undefined || throttledPeriods === undefined
                ? undefined
                : { throttledMs: Math.round(throttledUsec / 1000), throttledPeriods },
        cpuQuotaCores,
        memoryBytes,
        workingSetBytes: memoryBytes === undefined ? undefined : Math.max(0, memoryBytes - (memory["inactive_file"] ?? 0)),
        memoryLimitBytes: cgroupNumber(max),
        ...opt("memoryBreakdown", memoryBreakdownOf(memory)),
        swapBytes: cgroupNumber(swap),
        swapLimitBytes: cgroupNumber(swapMax),
        memoryEvents: flatKeyed(events),
        pressure,
    };
};
