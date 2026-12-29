import { runnerSlots } from "./runner-scheduler.js";
import { WORKSPACE_ROOT } from "@intentic/constants";
import type { BudgetSnapshot } from "../workload/resource-budget.js";
import { FACTS_FRESH_MS, type FactsHub, refreshRunnerFacts } from "./fleet-facts.js";
import { hereFacts, machineFacts, parseGpuQuery } from "./machine-facts.js";

// A runner's facts are its hello's until someone asks again. What compares machines asks here: only the online ones,
// at most once per freshness window, and one ask per runner however many callers want it at once.

const hubOf = (online: readonly string[]) => {
    const asked: string[] = [];
    const hub: FactsHub = {
        // SAFETY: a refresh only asks whether a client exists; it never calls one.
        client: (id) => (online.includes(id) ? ({} as never) : undefined),
        refresh: async (id) => {
            asked.push(id);
        },
    };
    return { hub, asked };
};

test("asks only the connected runners, once however many callers want it, and again only once that has gone stale", async () => {
    const { hub, asked } = hubOf(["omen"]);
    let now = 1_000_000;
    const refresh = () => refreshRunnerFacts(hub, ["omen", "asleep"], () => now);
    await Promise.all([refresh(), refresh()]);
    now += FACTS_FRESH_MS - 1;
    await refresh();
    expect(asked).toEqual(["omen"]);
    now += 1;
    await refresh();
    expect(asked).toEqual(["omen", "omen"]);
});

// A runner that hangs would otherwise cost every ask its whole timeout.
test("a runner that fails to answer is not asked again within the window", async () => {
    const { hub, asked } = hubOf(["omen"]);
    const failing: FactsHub = {
        ...hub,
        refresh: async (id) => {
            asked.push(id);
            throw new Error("no answer in time");
        },
    };
    await refreshRunnerFacts(failing, ["omen"], () => 1_000_000);
    await refreshRunnerFacts(failing, ["omen"], () => 1_000_001);
    expect(asked).toEqual(["omen"]);
});

const GIB = 1024 ** 3;
const snapshot = (freeBytes: number | undefined, limitBytes: number | undefined, stallPercent = 0): BudgetSnapshot => ({
    at: 0,
    reading: { limitBytes, usedBytes: undefined, swapBytes: 0, stallPercent, oomKills: undefined },
    reservedBytes: 0,
    freeBytes,
    personNeedBytes: GIB,
    stallLimitPercent: 20,
    stallSustainedLimitPercent: 10,
});

type Measures = NonNullable<Parameters<typeof machineFacts>[1]>;
const machine = (over: Partial<Measures>): Measures => ({
    gpuPause: { reason: async () => undefined },
    budget: { snapshot: async () => snapshot(undefined, undefined) },
    pressure: async () => ({ cpu: undefined, memory: undefined, io: undefined }),
    os: () => ({ cores: 4, totalMemoryBytes: 8 * GIB, loadOne: 1 }),
    disk: async () => undefined,
    gpus: async () => [],
    ...over,
});
type Host = NonNullable<BudgetSnapshot["reading"]["host"]>;
const onHost = (freeBytes: number, host: Host, reservedBytes = 0): Measures => {
    const base = snapshot(freeBytes, 22 * GIB);
    return machine({ budget: { snapshot: async () => ({ ...base, reading: { ...base.reading, host }, reservedBytes }) } });
};

// The same ruler on both ends of the link: the budget's free figure, its limit, and the PSI readings.
test("a machine is measured by its own budget and pressure, with its load over its cores", async () => {
    const gpus = [{ name: "NVIDIA GeForce RTX 3080 Laptop GPU", memoryMb: 16_384 }];
    const facts = await machineFacts(
        WORKSPACE_ROOT,
        machine({
            budget: { snapshot: async () => snapshot(6 * GIB, 16 * GIB, 3) },
            pressure: async () => ({ cpu: { some: 42, full: 0 }, memory: undefined, io: undefined }),
            os: () => ({ cores: 8, totalMemoryBytes: 64 * GIB, loadOne: 4 }),
            disk: async () => ({ freeBytes: 10 * GIB }),
            gpus: async () => gpus,
            nix: async () => ({ packages: ["fd"], declarationHash: `sha256:${"ab".repeat(32)}` }),
        }),
    );
    expect(facts).toEqual({
        cpus: 8,
        processor: process.arch,
        memoryMb: 65_536,
        freeDiskMb: 10_240,
        load: 0.5,
        memoryFreeMb: 6_144,
        memoryLimitMb: 16_384,
        memoryStall: 3,
        cpuPressure: 42,
        gpus,
        nixPackages: ["fd"],
        nixDeclarationHash: `sha256:${"ab".repeat(32)}`,
    });
});

// What nvidia-smi's csv query answers, by name and memory; a name with commas of its own keeps them.
test("a machine's GPUs are read off nvidia-smi's answer", () => {
    expect(parseGpuQuery("NVIDIA GeForce RTX 5080 Laptop GPU, 16303\nTesla, Inc. X, 8192\n")).toEqual([
        { name: "NVIDIA GeForce RTX 5080 Laptop GPU", memoryMb: 16_303 },
        { name: "Tesla, Inc. X", memoryMb: 8_192 },
    ]);
});

// The budget carries what this sandbox's host last said: a VM with room on a Windows that has none is not a machine with
// room, and what was admitted a moment ago is not in the host's figure yet either (aligned with host-short.mjs: 1.5 GiB
// floor, 2.5 GiB heavy line, and uncapped when taking back all reportable pages still leaves Windows at or above 2.5 GiB).
test.each([
    { availableGib: 1.2, freeMb: 0 },
    { availableGib: 2, freeMb: 512 },
    { availableGib: 3.1, reportableGib: 0.5, freeMb: 12_288 },
    { availableGib: 3.1, reportableGib: 2.5, freeMb: 1_638 },
    { availableGib: 7.2, freeMb: 5_836 },
    { availableGib: 7.2, reservedGib: 1, freeMb: 4_812 },
    // A host with more room than the budget leaves the budget's own figure.
    { availableGib: 30, freeMb: 12_288 },
])(
    "a machine's free memory follows its host room above the 1.5 GiB floor and reportable pages: $availableGib GiB there is $freeMb MiB",
    async ({ availableGib, reservedGib, reportableGib, freeMb }) => {
        const host = { name: "omen", totalBytes: 32 * GIB, reserveBytes: 3.2 * GIB, availableBytes: availableGib * GIB };
        const base = snapshot(12 * GIB, 22 * GIB);
        const reading =
            reportableGib === undefined ? { ...base.reading, host } : { ...base.reading, host, reportableBytes: reportableGib * GIB };
        const facts = await machineFacts(WORKSPACE_ROOT, machine({ budget: { snapshot: async () => ({ ...base, reading, reservedBytes: (reservedGib ?? 0) * GIB }) } }));
        expect(facts.memoryFreeMb).toBe(freeMb);
        if (reportableGib !== undefined) {
            expect(facts.memoryReportableMb).toBe(Math.round(reportableGib * 1024));
        }
    },
);

// (2026-11-26) The computer under this sandbox in figures its owner can check, and which side its free memory came to;
// (2026-12-29) reserveMb reflects the 1.5 GiB floor kept free for Windows (host-short.mjs), and a host whose reportable
// pages cannot take Windows under 2.5 GiB is not binding.
test("this sandbox's facts carry the computer under it, and say whether its room is what is short", async () => {
    const rog = { name: "rog", totalBytes: 31.4 * GIB, reserveBytes: 3.1 * GIB };
    const short = onHost(10.5 * GIB, { ...rog, availableBytes: 3.2 * GIB, vmBytes: 16.6 * GIB, vmUnusedBytes: 3.5 * GIB });
    const said = { name: "rog", totalMb: 32_154, reserveMb: 1_536, ownFreeMb: 10_752 };
    expect(await hereFacts(WORKSPACE_ROOT, short)).toMatchObject({ memoryFreeMb: 1_740, host: { ...said, availableMb: 3_277, vmMb: 16_998, vmUnusedMb: 3_584, binding: true } });
    expect((await hereFacts(WORKSPACE_ROOT, onHost(10.5 * GIB, { ...rog, availableBytes: 20 * GIB }))).host).toEqual({ ...said, availableMb: 20_480, binding: false });
    // Even at 3.2 GiB available, when the VM has only 0.5 GiB reportable back to Windows, the host does not bind.
    const unbinding = onHost(10.5 * GIB, { ...rog, availableBytes: 3.2 * GIB, vmReportableBytes: 0.5 * GIB });
    expect(await hereFacts(WORKSPACE_ROOT, unbinding)).toMatchObject({ memoryFreeMb: 10_752, host: { ...said, availableMb: 3_277, binding: false } });
    // A runner's answer to its parent leaves the computer out: the parent reads it from its own heartbeat.
    expect(await machineFacts(WORKSPACE_ROOT, short)).not.toHaveProperty("host");
});

test("what a machine cannot measure is left out, never reported as zero", async () => {
    const refuse = async () => {
        throw new Error("no PSI on this kernel");
    };
    expect(await machineFacts(WORKSPACE_ROOT, machine({ pressure: refuse, nix: refuse }))).toEqual({ cpus: 4, processor: process.arch, memoryMb: 8_192, freeDiskMb: 0, load: 0.25, memoryStall: 0, gpus: [] });
    // A machine with no Nix profile says so with an empty list and empty digest: a parent whose turns rely on one must
    // hear "none" from it, apart from the silence of a runner that predates the question (environment/nix/nix-runner-gap.ts).
    const none = await machineFacts(WORKSPACE_ROOT, machine({ nix: async () => undefined }));
    expect(none.nixPackages).toEqual([]);
    expect(none.nixDeclarationHash).toBe("");
});

test("placement respects CPU affinity and fractional cgroup quotas", async () => {
    const facts = await machineFacts(
        WORKSPACE_ROOT,
        machine({
            os: () => ({ cores: 32, schedulable: 12, quota: 2.5, totalMemoryBytes: 64 * GIB, loadOne: 2 }),
        }),
    );
    expect(facts).toMatchObject({ logicalCpus: 32, schedulableCpus: 12, cpuQuotaCores: 2.5, cpus: 2, load: 0.06 });
    expect(runnerSlots(facts)).toBe(1);
});

test("a name without a memory column survives and an NVIDIA error is not a GPU", () => {
    expect(parseGpuQuery("Example GPU\nNVIDIA-SMI has failed")).toEqual([{ name: "Example GPU", memoryMb: 0 }]);
});

test("a pause removes the GPU from local and runner placement before a hardware query", async () => {
    const gpus = jest.fn(async () => [{ name: "test", memoryMb: 8192 }]);
    const sources = machine({ gpus, gpuPause: { reason: async () => "host reset" } });
    expect((await machineFacts(WORKSPACE_ROOT, sources)).gpus).toEqual([]);
    expect((await hereFacts(WORKSPACE_ROOT, sources)).gpus).toEqual([]);
    expect(gpus).not.toHaveBeenCalled();
});
