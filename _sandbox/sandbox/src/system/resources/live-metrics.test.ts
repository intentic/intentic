import { WORKSPACE_ROOT } from "@intentic/constants";
import { countedBytesOf } from "@intentic/constants/memory-room";
import { DAEMON_OWNER, DETACHED_ENV, type DetachedKind, ONE_SHOT_OWNER, WORKLOAD_ENV } from "../../seams/workload-stamp.js";
import { readMemoryReading } from "../../workload/readings/room-readings.js";
import { createResourceBudget, type ResourceBudget } from "../../workload/resource-budget.js";
import { readCgroup } from "./cgroup.js";
import {
    createLiveMetrics,
    type DaemonReading,
    daemonUsageOf,
    type LiveMetricsSource,
    type MachineReading,
    type ProcessSample,
    sandboxUsageOf,
    sessionsOf,
    totalsOf,
} from "./live-metrics.js";

/* What GET /system/metrics answers and what it costs to answer. Every figure is checked against the fake /proc below,
 * whose counters these tests move by hand, so a CPU percentage is an exact expectation rather than a range. */

const PAGE = 4096;
const TICKS = 100;
const DAEMON_PID = 1000;

interface FakeProcess {
    comm: string;
    owner?: string;
    cmdline?: string;
    // Own user+system ticks, and ticks of reaped children (cutime+cstime), as /proc/<pid>/stat reports them.
    ticks: number;
    reaped?: number;
    rssPages: number;
    // Swapped out, in kB as /proc/<pid>/status says it.
    swapKb?: number;
    // The daemon's detached kind it was started as (INTENTIC_DETACHED).
    detached?: DetachedKind;
    start?: number;
}

// One /proc/<pid>/stat line, with utime/stime and cutime/cstime split so the parser's sums are exercised.
const statLine = (pid: number, process: FakeProcess): string =>
    `${pid} (${process.comm}) S 1 ${pid} ${pid} 0 -1 4194304 0 0 0 0 ${process.ticks} 0 ${process.reaped ?? 0} 0 20 0 1 0 ${process.start ?? 7} 1000000 ${process.rssPages}`;

interface FakeHost {
    readonly source: LiveMetricsSource;
    readonly processes: Map<number, FakeProcess>;
    readonly files: Map<string, string>;
    // Every path read, in order, so a test can say what a reading cost.
    readonly reads: string[];
    clock: number;
    daemon: DaemonReading;
    listings: number;
}

const machine: MachineReading = { cores: 8, totalMemoryBytes: 32 * 2 ** 30, freeMemoryBytes: 20 * 2 ** 30, loadAverage: [1.5, 1.25, 1] };

// The daemon's budget over the host's files, on its clock; read past the source, so a test counting what the scan read
// counts the scan alone.
const budgetOf = (host: FakeHost): ResourceBudget =>
    createResourceBudget({ read: () => readMemoryReading(async (path) => host.files.get(path)), now: () => host.clock, sampleMs: 0 });

const fakeHost = (processes: Record<number, FakeProcess>, files: Record<string, string> = {}): FakeHost => {
    const host: FakeHost = {
        processes: new Map(Object.entries(processes).map(([pid, process]) => [Number(pid), process])),
        files: new Map(Object.entries(files)),
        reads: [],
        clock: 1_000_000,
        daemon: { pid: DAEMON_PID, rssBytes: 300 * 2 ** 20, heapUsedBytes: 120 * 2 ** 20, cpuMicros: 0, loopActiveMs: 0, loopIdleMs: 0 },
        listings: 0,
        source: {
            listPids: async () => {
                host.listings += 1;
                return [DAEMON_PID, ...host.processes.keys()];
            },
            readText: async (path) => {
                host.reads.push(path);
                const match = /^\/proc\/(\d+)\/(stat|status|environ|cmdline|cgroup)$/u.exec(path);
                if (match === null) {
                    return host.files.get(path);
                }
                const pid = Number(match[1]);
                const process = host.processes.get(pid);
                if (process === undefined) {
                    // The daemon's own status is a file a test sets; any other unlisted pid has exited.
                    return host.files.get(path);
                }
                switch (match[2]) {
                    case "stat": {
                        return statLine(pid, process);
                    }
                    case "status": {
                        return `Name:\t${process.comm}\nVmRSS:\t${(process.rssPages * PAGE) / 1024} kB\nVmSwap:\t${process.swapKb ?? 0} kB\n`;
                    }
                    case "environ": {
                        return [
                            "PATH=/usr/bin",
                            ...(process.owner === undefined ? [] : [`${WORKLOAD_ENV}=${process.owner}`]),
                            ...(process.detached === undefined ? [] : [`${DETACHED_ENV}=${process.detached}`]),
                        ].join("\0");
                    }
                    case "cmdline": {
                        return (process.cmdline ?? process.comm).replaceAll(" ", "\0");
                    }
                    default: {
                        return "0::/";
                    }
                }
            },
            disk: async () => ({ usedBytes: 40 * 2 ** 30, totalBytes: 200 * 2 ** 30 }),
            units: async () => ({ pageBytes: PAGE, ticksPerSecond: TICKS }),
            daemon: () => host.daemon,
            machine: () => machine,
            now: () => host.clock,
        },
    };
    return host;
};

const identityReads = (host: FakeHost, pid: number): number => host.reads.filter((path) => path === `/proc/${pid}/environ`).length;

// Moves one live process's counters, the way time passing does.
const change = (host: FakeHost, pid: number, counters: Partial<Pick<FakeProcess, "ticks" | "reaped">>): void => {
    const process = host.processes.get(pid);
    if (process === undefined) {
        throw new Error(`no fake process ${pid}`);
    }
    host.processes.set(pid, { ...process, ...counters });
};

describe("attributing processes", () => {
    const sample = (
        owner: string | undefined,
        role: ProcessSample["role"],
        rssBytes: number,
        ticks: number,
        more: Partial<Pick<ProcessSample, "swapBytes" | "program" | "detached">> = {},
    ): ProcessSample => ({
        owner,
        role,
        rssBytes,
        swapBytes: more.swapBytes ?? 0,
        ticks,
        program: more.program ?? "node",
        detached: more.detached,
    });

    test("a conversation's figures are its stamped processes; the sandbox's own and the unstamped are apart, by kind", () => {
        const totals = totalsOf([
            sample("conv-a", "agentRuntime", 300, 50, { swapBytes: 40 }),
            sample("conv-a", "toolchain", 700, 25),
            sample("conv-b", "browser", 900, 10),
            sample(DAEMON_OWNER, "agentRuntime", 400, 5),
            sample(ONE_SHOT_OWNER, "agentRuntime", 100, 1),
            // A detached child of the daemon's own kind is shared work; one of a conversation's kind without its stamp
            // is a spawner that forgot, and is unstamped.
            sample(undefined, "toolchain", 50, 1, { detached: "probe", program: "git" }),
            sample(undefined, "toolchain", 60, 1, { detached: "edit-rule", program: "tsgo" }),
            sample(undefined, "languageServer", 800, 2, { program: "tsgo", swapBytes: 200 }),
        ]);
        expect(Object.fromEntries(totals.owners)).toEqual({
            "conv-a": { processes: 2, rssBytes: 1000, swapBytes: 40, ticks: 75 },
            "conv-b": { processes: 1, rssBytes: 900, swapBytes: 0, ticks: 10 },
        });
        expect(totals.shared).toEqual({ processes: 3, rssBytes: 550, swapBytes: 0, ticks: 7 });
        expect(totals.unstamped).toEqual({ processes: 2, rssBytes: 860, swapBytes: 200, ticks: 3 });
        expect(totals.unstampedPrograms).toEqual([{ program: "tsgo", processes: 2, rssBytes: 860, swapBytes: 200 }]);
        expect(totals.roles).toEqual({
            agentRuntime: { processes: 3, rssBytes: 800, swapBytes: 40 },
            toolchain: { processes: 3, rssBytes: 810, swapBytes: 0 },
            browser: { processes: 1, rssBytes: 900, swapBytes: 0 },
            languageServer: { processes: 1, rssBytes: 800, swapBytes: 200 },
        });
        expect(totals.ticks).toBe(95);
    });

    test("CPU is the growth of a conversation's ticks over the window, as a percentage of one core", () => {
        const totals = totalsOf([
            sample("steady", "agentRuntime", 1, 450),
            sample("shrunk", "agentRuntime", 1, 10),
            sample("new", "toolchain", 1, 60),
        ]);
        const baseline = new Map([
            ["steady", 150],
            ["shrunk", 200],
        ]);
        expect(sessionsOf(totals, baseline, 3_000, TICKS)).toEqual({
            // 300 ticks at 100/s is 3 s of CPU in a 3 s window: one full core.
            steady: { processes: 1, rssBytes: 1, swapBytes: 0, cpuPercent: 100 },
            // A member left mid-window taking its ticks along; that is not negative work.
            shrunk: { processes: 1, rssBytes: 1, swapBytes: 0, cpuPercent: 0 },
            // Absent from the baseline means started inside the window, so every tick it has is the window's.
            new: { processes: 1, rssBytes: 1, swapBytes: 0, cpuPercent: 20 },
        });
        expect(sessionsOf(totals, undefined, undefined, TICKS)).toEqual({
            steady: { processes: 1, rssBytes: 1, swapBytes: 0 },
            shrunk: { processes: 1, rssBytes: 1, swapBytes: 0 },
            new: { processes: 1, rssBytes: 1, swapBytes: 0 },
        });
    });
});

describe("the sandbox and the daemon", () => {
    const files: Record<string, string> = {
        "/sys/fs/cgroup/cpu.stat": "usage_usec 100\n",
        "/sys/fs/cgroup/cpu.max": "200000 100000\n",
        "/sys/fs/cgroup/memory.current": `${10 * 2 ** 30}\n`,
        "/sys/fs/cgroup/memory.max": `${16 * 2 ** 30}\n`,
        "/sys/fs/cgroup/memory.stat": `anon ${5 * 2 ** 30}\nfile ${4 * 2 ** 30}\nkernel ${2 ** 30}\ninactive_file ${3 * 2 ** 30}\n`,
        "/sys/fs/cgroup/memory.swap.current": `${2 ** 30}\n`,
        "/sys/fs/cgroup/cpu.pressure": "some avg10=1.50 avg60=0.00 avg300=0.00 total=1\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=0\n",
        "/sys/fs/cgroup/memory.pressure": "some avg10=12.25 avg60=0.00 avg300=0.00 total=1\nfull avg10=3.00 avg60=0.00 avg300=0.00 total=0\n",
        "/sys/fs/cgroup/io.pressure": "some avg10=0.00 avg60=0.00 avg300=0.00 total=0\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=0\n",
    };
    const cgroupOf = (texts: Record<string, string>) => readCgroup(async (path) => texts[path]);
    // The daemon's budget over the same files, as the gate reads them.
    const budgetOver = (texts: Record<string, string>): ResourceBudget =>
        createResourceBudget({ read: () => readMemoryReading(async (path) => texts[path]), sampleMs: 0 });
    const usageOf = async (texts: Record<string, string>, rest: { readonly disk?: { usedBytes: number; totalBytes: number }; readonly processes: number; readonly coresUsed?: number }) =>
        sandboxUsageOf({
            cgroup: await cgroupOf(texts),
            room: await budgetOver(texts).snapshot(),
            machine,
            disk: rest.disk,
            processes: rest.processes,
            coresUsed: rest.coresUsed,
        });

    // Used and free are the resident part alone (16 − 7 GiB): the 1 GiB in swap leaves that room free, and is its own figure.
    test("memory is what the budget counts against its limit, swap apart, and CPU is against the quota", async () => {
        expect(await usageOf(files, { disk: { usedBytes: 5, totalBytes: 9 }, processes: 42, coresUsed: 0.5 })).toEqual({
            cpuPercent: 25,
            cores: 2,
            memoryBytes: 7 * 2 ** 30,
            memoryLimitBytes: 16 * 2 ** 30,
            memoryBreakdown: {
                anonymousBytes: 5 * 2 ** 30,
                countedFileCacheBytes: 2 ** 30,
                kernelBytes: 2 ** 30,
                inactiveFileCacheBytes: 3 * 2 ** 30,
            },
            swapBytes: 2 ** 30,
            swapFull: false,
            memoryRoom: {
                freeBytes: 9 * 2 ** 30,
                reservedBytes: 0,
                personNeedBytes: 2 ** 30,
                stallPercent: 3,
                stallLimitPercent: 20,
                stallSustainedPercent: 0,
                stallSustainedLimitPercent: 10,
            },
            diskBytes: 5,
            diskTotalBytes: 9,
            loadAverage: [1.5, 1.25, 1],
            machineCores: 8,
            processes: 42,
            pressure: { cpu: 1.5, memory: 12.25, io: 0 },
        });
    });

    test("without a cgroup it reads the machine, and says nothing it cannot see", async () => {
        expect(await usageOf({ "/sys/fs/cgroup/memory.max": "max\n" }, { processes: 3 })).toEqual({
            cores: 8,
            memoryBytes: 12 * 2 ** 30,
            memoryLimitBytes: 32 * 2 ** 30,
            memoryRoom: {
                reservedBytes: 0,
                personNeedBytes: 2 ** 30,
                stallPercent: 0,
                stallLimitPercent: 20,
                stallSustainedPercent: 0,
                stallSustainedLimitPercent: 10,
            },
            loadAverage: [1.5, 1.25, 1],
            machineCores: 8,
            processes: 3,
        });
    });

    // 7 GiB resident + 9.5 of 10 GiB swapped: swap is full, so the gauge reads 16.5 of 16 GiB, as the gate counts it.
    test("once swap is full the gauge counts it in used, and says swap is full against its limit", async () => {
        const full = { ...files, "/sys/fs/cgroup/memory.swap.current": `${9.5 * 2 ** 30}\n`, "/sys/fs/cgroup/memory.swap.max": `${10 * 2 ** 30}\n` };
        const shown = await usageOf(full, { processes: 1 });
        expect(shown).toMatchObject({
            memoryBytes: 16.5 * 2 ** 30,
            swapBytes: 9.5 * 2 ** 30,
            swapLimitBytes: 10 * 2 ** 30,
            swapFull: true,
            memoryRoom: { freeBytes: 0 },
        });
        // The resident categories are still measured as-is, not inflated by swap to force a headline sum.
        expect(shown.memoryBreakdown).toEqual({
            anonymousBytes: 5 * 2 ** 30,
            countedFileCacheBytes: 2 ** 30,
            kernelBytes: 2 ** 30,
            inactiveFileCacheBytes: 3 * 2 ** 30,
        });
    });

    test("measured zeros and partial categories survive propagation without defaults", async () => {
        const zero = await usageOf(
            {
                "/sys/fs/cgroup/memory.current": "0\n",
                "/sys/fs/cgroup/memory.max": `${16 * 2 ** 30}\n`,
                "/sys/fs/cgroup/memory.stat": "anon 0\nfile 0\nkernel 0\ninactive_file 0\n",
            },
            { processes: 1 },
        );
        expect(zero.memoryBytes).toBe(0);
        expect(zero.memoryBreakdown).toEqual({ anonymousBytes: 0, countedFileCacheBytes: 0, kernelBytes: 0, inactiveFileCacheBytes: 0 });
        const partial = await usageOf(
            { ...files, "/sys/fs/cgroup/memory.stat": `anon ${5 * 2 ** 30}\nfile ${4 * 2 ** 30}\ninactive_file ${3 * 2 ** 30}\n` },
            { processes: 1 },
        );
        expect(partial.memoryBytes).toBe(7 * 2 ** 30);
        expect(partial.memoryBreakdown).toEqual({
            anonymousBytes: 5 * 2 ** 30,
            countedFileCacheBytes: 2 ** 30,
            inactiveFileCacheBytes: 3 * 2 ** 30,
        });
    });

    test("no memory.stat means no breakdown even when the cgroup headline is measured", async () => {
        const texts = { ...files };
        delete texts["/sys/fs/cgroup/memory.stat"];
        const shown = await usageOf(texts, { processes: 1 });
        expect([shown.memoryBytes, shown.memoryLimitBytes]).toEqual([10 * 2 ** 30, 16 * 2 ** 30]);
        expect(Object.hasOwn(shown, "memoryBreakdown")).toBe(false);
    });

    test("a cgroup breakdown is not attached to the budget's machine-memory fallback", async () => {
        const cgroup = await cgroupOf(files);
        expect(cgroup.memoryBreakdown).toEqual({
            anonymousBytes: 5 * 2 ** 30,
            countedFileCacheBytes: 2 ** 30,
            kernelBytes: 2 ** 30,
            inactiveFileCacheBytes: 3 * 2 ** 30,
        });
        const shown = sandboxUsageOf({
            cgroup,
            room: await budgetOver({}).snapshot(),
            machine,
            disk: undefined,
            processes: 1,
            coresUsed: undefined,
        });
        expect([shown.memoryBytes, shown.memoryLimitBytes]).toEqual([12 * 2 ** 30, 32 * 2 ** 30]);
        expect(Object.hasOwn(shown, "memoryBreakdown")).toBe(false);
    });

    test("memory.stat alone is not a cgroup memory reading, even when the budget measured one", async () => {
        const texts = { ...files };
        delete texts["/sys/fs/cgroup/memory.current"];
        const cgroup = await cgroupOf(texts);
        expect(cgroup.memoryBytes).toBeUndefined();
        expect(cgroup.memoryBreakdown).toEqual({
            anonymousBytes: 5 * 2 ** 30,
            countedFileCacheBytes: 2 ** 30,
            kernelBytes: 2 ** 30,
            inactiveFileCacheBytes: 3 * 2 ** 30,
        });
        const shown = sandboxUsageOf({
            cgroup,
            room: await budgetOver(files).snapshot(),
            machine,
            disk: undefined,
            processes: 1,
            coresUsed: undefined,
        });
        expect([shown.memoryBytes, shown.memoryLimitBytes]).toEqual([7 * 2 ** 30, 16 * 2 ** 30]);
        expect(Object.hasOwn(shown, "memoryBreakdown")).toBe(false);
    });

    test("the independently sampled breakdown does not replace or force a sum to the budget headline", async () => {
        const shown = sandboxUsageOf({
            cgroup: await cgroupOf(files),
            room: await budgetOver({ ...files, "/sys/fs/cgroup/memory.current": `${11 * 2 ** 30}\n` }).snapshot(),
            machine,
            disk: undefined,
            processes: 1,
            coresUsed: undefined,
        });
        expect([shown.memoryBytes, shown.memoryRoom?.freeBytes]).toEqual([8 * 2 ** 30, 8 * 2 ** 30]);
        expect(shown.memoryBreakdown).toEqual({
            anonymousBytes: 5 * 2 ** 30,
            countedFileCacheBytes: 2 ** 30,
            kernelBytes: 2 ** 30,
            inactiveFileCacheBytes: 3 * 2 ** 30,
        });
    });

    test("memory.high, where the kernel starts throttling, is the limit the gauge shows", async () => {
        const throttled = { ...files, "/sys/fs/cgroup/memory.high": `${14 * 2 ** 30}\n` };
        expect((await usageOf(throttled, { processes: 1 })).memoryLimitBytes).toBe(14 * 2 ** 30);
    });

    // The promise the gauge makes: when it turns amber, a person's turn is held, and when it does not, it is not.
    test("the gauge and the gate read one snapshot: the same limit, used, free and stall, and the same verdict", async () => {
        // 18.5 GiB less 3 GiB of reclaimable cache leaves 15.5 GiB resident against 16: 0.5 GiB free, short of a turn.
        // A full swap makes 10 GiB short as well (7 resident + 9.5 swapped), and so does a minute of stall at 10%.
        const cases = [
            { name: "roomy", texts: files, short: false },
            { name: "resident", texts: { ...files, "/sys/fs/cgroup/memory.current": `${18.5 * 2 ** 30}\n` }, short: true },
            {
                name: "swap full",
                texts: { ...files, "/sys/fs/cgroup/memory.swap.current": `${9.5 * 2 ** 30}\n`, "/sys/fs/cgroup/memory.swap.max": `${10 * 2 ** 30}\n` },
                short: true,
            },
            {
                name: "sustained stall",
                texts: { ...files, "/sys/fs/cgroup/memory.pressure": "some avg10=30.00 avg60=20.00\nfull avg10=15.00 avg60=12.00 avg300=1.00 total=0\n" },
                short: true,
            },
        ];
        for (const { name, texts, short } of cases) {
            const budget = budgetOver(texts);
            const shown = sandboxUsageOf({ cgroup: await cgroupOf(texts), room: await budget.snapshot(), machine, disk: undefined, processes: 1, coresUsed: undefined });
            const { reading } = await budget.snapshot();
            expect([shown.memoryBytes, shown.memoryLimitBytes, shown.memoryRoom?.stallPercent]).toEqual([countedBytesOf(reading), reading.limitBytes, reading.stallPercent]);
            const room = shown.memoryRoom;
            const warns =
                room !== undefined &&
                ((room.freeBytes ?? Number.POSITIVE_INFINITY) < room.personNeedBytes ||
                    room.stallPercent >= room.stallLimitPercent ||
                    (room.stallSustainedPercent ?? 0) >= (room.stallSustainedLimitPercent ?? Number.POSITIVE_INFINITY));
            const verdict = (await budget.admit({ workload: "agentRuntime", attended: true, actor: "ada" })).verdict;
            expect({ name, warns, verdict }).toEqual({ name, warns: short, verdict: short ? "refuse" : "run" });
        }
    });

    test("the daemon's CPU is of one core and its loop figure is the busy share of loop time", () => {
        const before: DaemonReading = { pid: 1, rssBytes: 1, heapUsedBytes: 1, cpuMicros: 1_000_000, loopActiveMs: 100, loopIdleMs: 900 };
        const now: DaemonReading = { pid: 1, rssBytes: 7, heapUsedBytes: 3, cpuMicros: 1_600_000, loopActiveMs: 400, loopIdleMs: 3_600 };
        expect(daemonUsageOf(now, before, 2_000)).toEqual({ rssBytes: 7, heapUsedBytes: 3, cpuPercent: 30, eventLoopPercent: 10 });
        expect(daemonUsageOf(now, undefined, undefined)).toEqual({ rssBytes: 7, heapUsedBytes: 3 });
    });
});

describe("a reading", () => {
    const stamped = (): FakeHost =>
        fakeHost(
            {
                10: { comm: "claude", owner: "conv-a", ticks: 1_000, rssPages: 25_600 },
                11: { comm: "bash", owner: "conv-a", ticks: 5, rssPages: 1_024 },
                20: { comm: "node", owner: DAEMON_OWNER, cmdline: "node /opt/gemini --acp", ticks: 50, rssPages: 51_200 },
                30: { comm: "tsgo", cmdline: "tsgo --lsp --stdio", ticks: 9, rssPages: 2_048 },
            },
            { "/sys/fs/cgroup/cpu.stat": "usage_usec 5000000\n" },
        );

    test("the first one has memory and no CPU: there is nothing earlier to measure from", async () => {
        const host = stamped();
        const metrics = await createLiveMetrics({ workspaceRoot: WORKSPACE_ROOT, budget: budgetOf(host), source: host.source }).read();
        expect(metrics.windowMs).toBeUndefined();
        expect(metrics.sandbox.cpuPercent).toBeUndefined();
        expect(metrics.daemon).toEqual({ rssBytes: 300 * 2 ** 20, heapUsedBytes: 120 * 2 ** 20 });
        expect(metrics.sessions).toEqual({ "conv-a": { processes: 2, rssBytes: 26_624 * PAGE, swapBytes: 0 } });
        expect(metrics.roles).toEqual({
            agentRuntime: { processes: 2, rssBytes: (25_600 + 51_200) * PAGE, swapBytes: 0 },
            terminal: { processes: 1, rssBytes: 1_024 * PAGE, swapBytes: 0 },
            languageServer: { processes: 1, rssBytes: 2_048 * PAGE, swapBytes: 0 },
        });
        // The daemon counts as running, and is never scanned: its figures are its own.
        expect(metrics.sandbox.processes).toBe(5);
        expect(host.reads).not.toContain(`/proc/${DAEMON_PID}/stat`);
    });

    test("a cache-heavy live reading reports measured categories, not a remainder after process RSS", async () => {
        const host = fakeHost(
            { 10: { comm: "claude", owner: "conv-a", ticks: 1_000, rssPages: 16_384 } },
            {
                "/sys/fs/cgroup/memory.current": `${10 * 2 ** 30}\n`,
                "/sys/fs/cgroup/memory.max": `${16 * 2 ** 30}\n`,
                "/sys/fs/cgroup/memory.stat": `anon ${2 ** 30}\nfile ${8 * 2 ** 30}\nkernel ${2 ** 30}\ninactive_file ${7 * 2 ** 30}\n`,
            },
        );
        const metrics = await createLiveMetrics({ workspaceRoot: WORKSPACE_ROOT, budget: budgetOf(host), source: host.source }).read();
        expect(metrics.sandbox.memoryBytes).toBe(3 * 2 ** 30);
        expect(metrics.sandbox.memoryBreakdown).toEqual({
            anonymousBytes: 2 ** 30,
            countedFileCacheBytes: 2 ** 30,
            kernelBytes: 2 ** 30,
            inactiveFileCacheBytes: 7 * 2 ** 30,
        });
        expect(metrics.sessions).toEqual({ "conv-a": { processes: 1, rssBytes: 16_384 * PAGE, swapBytes: 0 } });
        expect(metrics.roles).toEqual({ agentRuntime: { processes: 1, rssBytes: 16_384 * PAGE, swapBytes: 0 } });
        expect(host.reads.filter((path) => path === "/sys/fs/cgroup/memory.stat")).toEqual(["/sys/fs/cgroup/memory.stat"]);
    });

    test("the next one measures CPU since the first, a command that finished and was reaped included", async () => {
        const host = stamped();
        const live = createLiveMetrics({ workspaceRoot: WORKSPACE_ROOT, budget: budgetOf(host), source: host.source });
        await live.read();

        host.clock += 2_000;
        host.daemon = { ...host.daemon, cpuMicros: 200_000, loopActiveMs: 50, loopIdleMs: 1_950 };
        host.files.set("/sys/fs/cgroup/cpu.stat", "usage_usec 9000000\n");
        // The agent ran for a second and its bash finished a 0.5 s command it reaped: all of it is the conversation's.
        change(host, 10, { ticks: 1_100 });
        change(host, 11, { reaped: 50 });

        const metrics = await live.read();
        expect(metrics.windowMs).toBe(2_000);
        expect(metrics.sessions["conv-a"]).toEqual({ processes: 2, rssBytes: 26_624 * PAGE, swapBytes: 0, cpuPercent: 75 });
        // 4 s of cgroup CPU in 2 s on 8 cores.
        expect(metrics.sandbox.cpuPercent).toBe(25);
        expect(metrics.daemon).toEqual({ rssBytes: 300 * 2 ** 20, heapUsedBytes: 120 * 2 ** 20, cpuPercent: 10, eventLoopPercent: 2.5 });
    });

    test("a process is identified once in its life, and again only when its pid now names someone else", async () => {
        const host = stamped();
        const live = createLiveMetrics({ workspaceRoot: WORKSPACE_ROOT, budget: budgetOf(host), source: host.source });
        await live.read();
        host.clock += 2_000;
        await live.read();
        expect(identityReads(host, 10)).toBe(1);

        // Same pid, a later start: the old process exited and the kernel reused its number.
        host.processes.set(10, { comm: "node", owner: "conv-b", ticks: 3, rssPages: 10, start: 99 });
        host.clock += 2_000;
        const metrics = await live.read();
        expect(identityReads(host, 10)).toBe(2);
        expect(Object.keys(metrics.sessions).toSorted()).toEqual(["conv-a", "conv-b"]);
    });

    test("boards asking together cost one scan, and one asking again within a second is answered from it", async () => {
        const host = stamped();
        const live = createLiveMetrics({ workspaceRoot: WORKSPACE_ROOT, budget: budgetOf(host), source: host.source });
        const [first, second] = await Promise.all([live.read(), live.read()]);
        expect(second).toBe(first);
        host.clock += 500;
        expect(await live.read()).toBe(first);
        expect(host.listings).toBe(1);

        host.clock += 600;
        expect((await live.read()).at).toBe(host.clock);
        expect(host.listings).toBe(2);
    });

    test("after a quiet spell the reading carries no CPU rather than an average over it", async () => {
        const host = stamped();
        const live = createLiveMetrics({ workspaceRoot: WORKSPACE_ROOT, budget: budgetOf(host), source: host.source });
        await live.read();
        host.clock += 60_000;
        const late = await live.read();
        expect(late.windowMs).toBeUndefined();
        expect(late.sessions["conv-a"]).toEqual({ processes: 2, rssBytes: 26_624 * PAGE, swapBytes: 0 });

        // It becomes the baseline, so the one after it measures again.
        host.clock += 3_000;
        expect((await live.read()).windowMs).toBe(3_000);
    });

    test("a process gone between the listing and its read is simply not counted", async () => {
        const host = stamped();
        const listed = host.source.listPids;
        const live = createLiveMetrics({
            workspaceRoot: WORKSPACE_ROOT,
            budget: budgetOf(host),
            source: { ...host.source, listPids: async () => [...(await listed()), 4_242] },
        });
        expect((await live.read()).sandbox.processes).toBe(5);
    });
});

// The promise /agents makes: every process the sandbox holds is on exactly one card or on the line for what is no
// conversation's, so the cards and that line add up to the whole, memory (resident + swapped), processes and CPU alike.
describe("cards and the rest add up to the whole", () => {
    const held = (group: { readonly rssBytes: number; readonly swapBytes?: number | undefined }): number => group.rssBytes + (group.swapBytes ?? 0);

    const crowded = (): FakeHost =>
        fakeHost(
            {
                10: { comm: "claude", owner: "conv-a", ticks: 1_000, rssPages: 25_600, swapKb: 2_048 },
                11: { comm: "tsgo", owner: "conv-a", cmdline: "tsgo -p tsconfig.json", ticks: 400, rssPages: 100_000, swapKb: 50_000 },
                12: { comm: "node", owner: "conv-b", ticks: 70, rssPages: 4_096 },
                20: { comm: "node", owner: DAEMON_OWNER, cmdline: "node /opt/gemini --acp", ticks: 50, rssPages: 51_200 },
                21: { comm: "git", detached: "probe", cmdline: "git status", ticks: 3, rssPages: 512 },
                30: { comm: "tsgo", cmdline: "tsgo --lsp --stdio", ticks: 9, rssPages: 2_048, swapKb: 1_000 },
                31: { comm: "tsgo", detached: "edit-rule", cmdline: "tsgo -p .", ticks: 900, rssPages: 300_000 },
            },
            { [`/proc/${DAEMON_PID}/status`]: "VmRSS:\t307200 kB\nVmSwap:\t4096 kB\n", "/sys/fs/cgroup/cpu.stat": "usage_usec 5000000\n" },
        );

    test("each process is counted once: on its conversation, or as the daemon, shared or unstamped", async () => {
        const host = crowded();
        const metrics = await createLiveMetrics({ workspaceRoot: WORKSPACE_ROOT, budget: budgetOf(host), source: host.source }).read();
        expect(metrics.sessions).toEqual({
            "conv-a": { processes: 2, rssBytes: 125_600 * PAGE, swapBytes: 52_048 * 1024 },
            "conv-b": { processes: 1, rssBytes: 4_096 * PAGE, swapBytes: 0 },
        });
        expect(metrics.unattributed).toEqual({
            daemon: { processes: 1, rssBytes: 300 * 2 ** 20, swapBytes: 4 * 2 ** 20 },
            shared: { processes: 2, rssBytes: 51_712 * PAGE, swapBytes: 0 },
            // A conversation's kind of check without the conversation's stamp is a spawner that forgot: said by name.
            unstamped: {
                processes: 2,
                rssBytes: 302_048 * PAGE,
                swapBytes: 1_000 * 1024,
                programs: [{ program: "tsgo", processes: 2, rssBytes: 302_048 * PAGE, swapBytes: 1_000 * 1024 }],
            },
        });
        expect(metrics.daemon.swapBytes).toBe(4 * 2 ** 20);
    });

    test("the cards plus the rest are the total, in memory, processes and CPU, on every reading", async () => {
        const host = crowded();
        const live = createLiveMetrics({ workspaceRoot: WORKSPACE_ROOT, budget: budgetOf(host), source: host.source });
        const readings = [await live.read()];
        host.clock += 2_000;
        host.daemon = { ...host.daemon, cpuMicros: 300_000 };
        change(host, 10, { ticks: 1_150 });
        change(host, 11, { ticks: 750 });
        change(host, 21, { ticks: 13 });
        change(host, 31, { ticks: 1_100 });
        // conv-b's process exits mid-window; a new unstamped one starts in it.
        host.processes.delete(12);
        host.processes.set(40, { comm: "rg", cmdline: "rg needle", ticks: 30, rssPages: 300, swapKb: 8 });
        readings.push(await live.read());

        for (const metrics of readings) {
            const { unattributed, processTotal } = metrics;
            if (unattributed === undefined || processTotal === undefined) {
                throw new Error("a reading without the rest or the total");
            }
            const parts = [...Object.values(metrics.sessions), unattributed.daemon, unattributed.shared, unattributed.unstamped];
            expect(parts.reduce((sum, part) => sum + held(part), 0)).toBe(held(processTotal));
            expect(parts.reduce((sum, part) => sum + part.processes, 0)).toBe(processTotal.processes);
            expect(processTotal.processes).toBe(metrics.sandbox.processes);
            if (metrics.windowMs !== undefined) {
                expect(parts.reduce((sum, part) => sum + (part.cpuPercent ?? 0), 0)).toBeCloseTo(processTotal.cpuPercent ?? Number.NaN, 5);
            }
        }
        const [, second] = readings;
        // 150 + 350 ticks in 2 s at 100/s; conv-b is gone with its process; 15% of a core is the daemon's own.
        expect(second?.sessions["conv-a"]?.cpuPercent).toBe(250);
        expect(second?.unattributed?.daemon.cpuPercent).toBe(15);
        // 10 of the probe's ticks; the edit check's 200 and the new rg's 30 are nobody's.
        expect(second?.unattributed?.shared.cpuPercent).toBe(5);
        expect(second?.unattributed?.unstamped.cpuPercent).toBe(115);
        expect(second?.processTotal?.cpuPercent).toBe(385);
    });
});
