import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import type { SandboxMetrics } from "@intentic/sandbox-contract/schemas/metrics";
import { demoMode } from "../mode";

// What GET /system/metrics answers on the demo box: a busy afternoon's readout that drifts between polls, so the
// board's geek metrics are seen moving. Every running agent gets a line and a settled one none, as on a real sandbox,
// where a finished turn's processes are gone.

const GIB = 2 ** 30;
const MIB = 2 ** 20;

// A slow swing in [-1, 1], one period a minute, phase-shifted per seed so no two figures move in step.
const swing = (now: number, seed: number): number => Math.sin((now / 60_000) * 2 * Math.PI + seed);

const tenth = (value: number): number => Math.round(value * 10) / 10;

// The full fleet (`?mode=full`) is served short of memory, as a box running too many agents is: near its limit, its swap
// full and work stalled on it, so the board's metrics show what they say when it matters (SandboxMetricsSummary's one line).
const short = demoMode.id === `full`;

// Every process once: the running agents', and what no conversation accounts for (the daemon, the shared language
// servers and translators, and the programs nothing claims), which the panel ranks among the cards: a build left running
// outside any session is the kind of thing it is opened to find.
const restOf = (now: number, daemonCpu: number): SandboxMetrics[`unattributed`] => ({
    daemon: { processes: 1, rssBytes: 320 * MIB, swapBytes: 0, cpuPercent: daemonCpu },
    shared: { processes: 46, rssBytes: Math.round(1.6 * GIB), swapBytes: Math.round(0.2 * GIB), cpuPercent: tenth(4 + swing(now, 7)) },
    unstamped: {
        processes: 9,
        rssBytes: 820 * MIB,
        swapBytes: 0,
        cpuPercent: tenth(110 + swing(now, 8) * 20),
        programs: [
            { program: `node`, processes: 5, rssBytes: 610 * MIB, swapBytes: 0 },
            { program: `dockerd`, processes: 1, rssBytes: 140 * MIB, swapBytes: 0 },
            { program: `sshd`, processes: 3, rssBytes: 70 * MIB, swapBytes: 0 },
        ],
    },
});

type Group = { readonly processes: number; readonly rssBytes: number; readonly swapBytes?: number; readonly cpuPercent?: number };

const totalOf = (groups: readonly Group[]): SandboxMetrics[`processTotal`] => ({
    processes: groups.reduce((sum, group) => sum + group.processes, 0),
    rssBytes: groups.reduce((sum, group) => sum + group.rssBytes, 0),
    swapBytes: groups.reduce((sum, group) => sum + (group.swapBytes ?? 0), 0),
    cpuPercent: tenth(groups.reduce((sum, group) => sum + (group.cpuPercent ?? 0), 0)),
});

// The same processes by what they do, the daemon apart: each kind's share of the memory and of the CPU, so both of the
// panel's lists add up to one box.
const KINDS = {
    toolchain: { processes: 38, memory: 0.36, cpu: 0.52 },
    agentRuntime: { processes: 16, memory: 0.24, cpu: 0.21 },
    browser: { processes: 24, memory: 0.17, cpu: 0.14 },
    languageServer: { processes: 3, memory: 0.1, cpu: 0.08 },
    other: { processes: 30, memory: 0.06, cpu: 0.03 },
    container: { processes: 4, memory: 0.05, cpu: 0.015 },
    terminal: { processes: 14, memory: 0.015, cpu: 0.004 },
    git: { processes: 2, memory: 0.005, cpu: 0.001 },
} as const satisfies Partial<Record<keyof SandboxMetrics[`roles`], { readonly processes: number; readonly memory: number; readonly cpu: number }>>;

const rolesOf = (total: Group, daemon: Group): SandboxMetrics[`roles`] =>
    Object.fromEntries(
        Object.entries(KINDS).map(([role, { processes, memory, cpu }]) => [
            role,
            {
                processes,
                rssBytes: Math.round((total.rssBytes - daemon.rssBytes) * memory),
                swapBytes: Math.round((total.swapBytes ?? 0) * memory),
                cpuPercent: tenth(((total.cpuPercent ?? 0) - (daemon.cpuPercent ?? 0)) * cpu),
            },
        ]),
    );

const CORES = 8;

export const demoMetrics = (now: number, roster: readonly AgentSummary[]): SandboxMetrics => {
    const running = roster.filter((agent) => agent.status === `running`);
    const daemonCpu = tenth(3.5 + swing(now, 4));
    const sessions = Object.fromEntries(
        running.map((agent, index) => [
            agent.id,
            {
                processes: 6 + index * 3,
                // Uneven, as real ones are; on the full board one holds a quarter of the box, which the panel warns of.
                rssBytes: Math.round((short && index === 2 ? 4_300 : 240 + ((index * 230) % 700) + swing(now, index) * 30) * MIB),
                swapBytes: index === 1 ? 120 * MIB : 0,
                cpuPercent: tenth(12 + ((index * 13) % 45) + swing(now, index + 1) * 8),
            },
        ]),
    );
    const unattributed = restOf(now, daemonCpu);
    const processTotal = totalOf([...Object.values(sessions), unattributed.daemon, unattributed.shared, unattributed.unstamped]);
    return {
        at: now,
        windowMs: 3_000,
        sandbox: {
            cpuPercent: tenth((processTotal.cpuPercent ?? 0) / CORES),
            cores: CORES,
            memoryBytes: Math.round(((short ? 15.2 : 9.4) + swing(now, 1) * 0.5) * GIB),
            memoryLimitBytes: 16 * GIB,
            memoryRoom: { freeBytes: Math.round((short ? 0.4 : 6.6) * GIB), reservedBytes: 0, personNeedBytes: GIB, stallPercent: short ? 4 : 0, stallLimitPercent: 20 },
            // Sample cache-heavy cgroup accounting, separate from the process RSS groups below.
            memoryBreakdown: {
                anonymousBytes: Math.round((short ? 9.6 : 4.6) * GIB),
                sharedMemoryBytes: Math.round(0.2 * GIB),
                countedFileCacheBytes: Math.round((4 + swing(now, 1) * 0.5) * GIB),
                kernelBytes: Math.round(0.6 * GIB),
                inactiveFileCacheBytes: Math.round(0.7 * GIB),
            },
            swapBytes: Math.round((short ? 3.9 : 0.6) * GIB),
            ...(short && { swapLimitBytes: 4 * GIB, swapFull: true }),
            diskBytes: 42 * GIB,
            diskTotalBytes: 100 * GIB,
            loadAverage: [tenth(2.4 + swing(now, 2)), 2.1, 1.8],
            machineCores: 16,
            processes: processTotal.processes,
            pressure: { cpu: tenth(3.2 + swing(now, 3) * 2), memory: short ? tenth(31 + swing(now, 6) * 4) : 0.4, io: 0.8 },
        },
        daemon: { rssBytes: 320 * MIB, swapBytes: 0, heapUsedBytes: 140 * MIB, cpuPercent: daemonCpu, eventLoopPercent: tenth(6 + swing(now, 5) * 2) },
        sessions,
        unattributed,
        processTotal,
        roles: rolesOf(processTotal, unattributed.daemon),
    };
};
