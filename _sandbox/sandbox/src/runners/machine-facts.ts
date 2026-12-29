import type { GpuPause } from "../hosts/gpu/gpu-pause.js";
import { cachedAsync } from "@intentic/base/held";
import { parseNvidiaSmi } from "@intentic/base/nvidia";
import { pathExists } from "@intentic/base/fs";
import { availableParallelism, cpus, loadavg, totalmem } from "node:os";
import { hostFloorBytes, hostRoomBytes, type HostRoom } from "@intentic/constants/memory-room";
import type { RunnerFacts } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import type { MachineHost } from "@intentic/sandbox-contract/schemas/offload";
import { gpuDevice } from "../hosts/gpu/gpu-state.js";
import { type Pressure, cpuCapacity, readCpuQuota, readPressure } from "../system/resources/cgroup.js";
import { readHistorySpace } from "../system/resources/storage/checkout-admission.js";
import { diskLedger } from "../system/resources/storage/disk-room/disk-ledger.js";
import { type DiskFacts, diskFactsOf, readDiskRoom } from "../system/resources/storage/disk-room/disk-room.js";
import { type NixProfileProvenance, nixProfileProvenance } from "../environment/nix/nix-profile.js";
import { runCheck } from "../workload/run-check.js";
import { opt } from "../opt.js";
import type { BudgetSnapshot, ResourceBudget } from "../workload/resource-budget.js";

// How big one machine is and how full it is right now, read the same way here and on every runner: a runner answers
// its parent's `describe` with it (runner-service.ts), and the fleet advice measures this sandbox with it
// (fleet-advice.ts), so two machines are compared by one ruler. Every figure is a cheap read (os counters, one statfs,
// the budget's shared snapshot, a PSI file): nothing here starts a process or waits on one.

const MB = 1_048_576;

export interface OsReading {
    readonly cores: number;
    readonly schedulable?: number;
    readonly quota?: number | undefined;
    readonly totalMemoryBytes: number;
    // The one-minute load average, not yet divided by the cores.
    readonly loadOne: number;
}

export interface MachineFactsSources {
    readonly budget: Pick<ResourceBudget, "snapshot">;
    readonly gpuPause: Pick<GpuPause, "reason">;
    // Injected for tests; the real ones read procfs, cgroup files and the os module.
    readonly pressure?: () => Promise<Pressure>;
    readonly os?: () => OsReading;
    readonly disk?: (path: string) => Promise<DiskFacts | undefined>;
    readonly gpus?: () => Promise<GpuFacts>;
    // The attributes and declaration digest this machine's Nix profile carries, undefined for no profile (nix-profile.ts nixProfileProvenance).
    readonly nix?: () => Promise<NixProfileProvenance | undefined>;
}

type GpuFacts = NonNullable<RunnerFacts["gpus"]>;

const realOs = async (): Promise<OsReading> => ({
    schedulable: availableParallelism(),
    quota: await readCpuQuota(),
    cores: cpus().length,
    totalMemoryBytes: totalmem(),
    loadOne: loadavg()[0] ?? 0,
});

/* A RUNNER'S DISK IS THE WINDOWS DRIVE UNDER ITS ENGINE WHERE THAT IS TIGHTER (2026-11-24). Inside a container on Docker
   Desktop a statfs reads the engine's virtual disk, which grows on its Windows drive up to a terabyte, so omen's runner
   kept reading hundreds of gigabytes free while C: went to 0: ten subagents were placed there at 02:06, Docker Desktop
   died at 05:12 and took the runner and every one of their turns with it. Read through the host drive's hint, as the
   sandbox's own checkouts are (checkout-admission.ts readHistorySpace); where ic gives none, the statfs stands. The
   unprivileged figure, as before: what any writer there can still use.

   AND ON A MACHINE THAT LENDS ITSELF, ITS HOST'S RESERVE (2026-12-08). Where the host keeps a share of its drive for its
   owner and CI and says what runners may still add (storage/disk-room/disk-room.ts), a runner reports that room less what it has
   already promised its own jobs, and whether it refuses disk work (its host wants its disk back, or no room is left):
   the same verdict its own admissions reach, so its parent stops placing there exactly while it would refuse. */
const realDisk = async (path: string): Promise<DiskFacts | undefined> => {
    // a disk that can't be read reports nothing free, the answer a host should plan around.
    const room = await readDiskRoom(() => readHistorySpace(path, false)).catch(() => undefined);
    return room === undefined ? undefined : diskFactsOf(room, diskLedger.promised(room.at));
};

const GPU_QUERY_MS = 5_000;
const NAMELESS: GpuFacts = [{ name: "GPU", memoryMb: 0 }];

// `name, memory MiB` per line, as nvidia-smi's csv query answers it.
// The runner protocol reserves zero for a driver that cannot report memory.
export const parseGpuQuery = (text: string): GpuFacts =>
    parseNvidiaSmi(text).map(({ name, memoryBytes }) => ({ name, memoryMb: Math.round((memoryBytes ?? 0) / MB) }));

// Use the same device and driver path as gpu-run for the management query.
const realGpus = async (libraries: string | undefined): Promise<GpuFacts> => {
    const tool = libraries && (await pathExists(`${libraries}/nvidia-smi`)) ? `${libraries}/nvidia-smi` : "nvidia-smi";
    const ran = await runCheck({
        argv: [tool, "--query-gpu=name,memory.total", "--format=csv,noheader,nounits"],
        env: libraries ? { ...process.env, LD_LIBRARY_PATH: libraries } : process.env,
        timeoutMs: GPU_QUERY_MS,
        workload: { class: "command" },
        kind: "probe",
        captureBytes: 4096,
    });
    // A GPU whose tool is missing or slow is still there; it is only nameless.
    const gpus = ran.exitCode === 0 ? parseGpuQuery(ran.stdout) : [];
    return gpus.length > 0 ? gpus : NAMELESS;
};
const inventory = cachedAsync<string, GpuFacts>({ ttlMs: 120_000, maxEntries: 1 });
const cachedGpus = (): Promise<GpuFacts> => {
    const device = gpuDevice();
    return device ? inventory.get(device.node, () => realGpus(device.libraries)) : Promise.resolve([]);
};

/* THE HOST'S OWN MEMORY IS PART OF A MACHINE'S ROOM (2026-11-24). A sandbox or runner on a Windows PC measures its cgroup
   and the WSL2 VM under it, never Windows, and one VM holds every tenant of that PC: each sandbox's runner, the owner's
   CI runners, `devices exec` work in a distro. On 2026-11-23 omen's Windows sat at 0.3 to 3 GiB available of 31.6 for
   four hours while the intentic and shinobi-society runners there (22 GiB caps each, in a 26 GiB VM) both read as
   roomy; the parents kept placing sessions and subagents on them until the machine froze (its agent's event loop stalled
   185 s), and Docker's engine died at 23:19 with five turns on it.

   ALIGNED WITH THE ROOM GATE (2026-12-29). The gate itself moved to `host-short.mjs` (1.5 GiB floor under which Windows
   thrashes, 2.5 GiB heavy-work line, and charging only what the VM handed back via free page reporting, since its file
   cache is already in Windows' `vmmemWSL`). Subtracting the full 10% host reserve (3.16 GiB on omen) and then stacking
   `PERSON_NEED_MB` (+1 GiB) and two agents (+1.5 GiB) on top marked omen Full below 4.17 GiB and "0 B RAM free" below
   3.16 GiB even while WSL had 14-18 GiB available and most of it was already charged to Windows. Both sides now read
   `hostRoomBytes` / `hostFloorBytes` from `@intentic/constants/memory-room`, and runners carry `MachineHost` just as
   this sandbox does so the UI names Windows' real Available figure rather than a clamped post-reserve remainder. */
const hostRoomMb = (host: HostRoom, reservedBytes = 0, reportableBytes?: number): number | undefined => {
    const room = hostRoomBytes(host, reservedBytes, reportableBytes);
    return room === undefined ? undefined : Math.max(0, Math.floor(room / MB));
};

const mbOf = (bytes: number): number => Math.max(0, Math.round(bytes / MB));

/** The computer under a machine in figures its owner can check (offload.ts MachineHostSchema), and whether its room binds it. */
const machineHostOf = (host: HostRoom, ownFreeMb: number | undefined, reservedBytes = 0, reportableBytes?: number): MachineHost => {
    const room = hostRoomMb(host, reservedBytes, reportableBytes);
    return {
        name: host.name,
        availableMb: mbOf(host.availableBytes),
        totalMb: Math.max(1, mbOf(host.totalBytes)),
        reserveMb: mbOf(hostFloorBytes(host)),
        ...opt("vmMb", host.vmBytes === undefined ? undefined : mbOf(host.vmBytes)),
        ...opt("vmUnusedMb", host.vmUnusedBytes === undefined ? undefined : mbOf(host.vmUnusedBytes)),
        ...opt("ownFreeMb", ownFreeMb),
        binding: room !== undefined && (ownFreeMb === undefined || room < ownFreeMb),
    };
};

// A machine's facts with its host's room folded into what it has free and `MachineHost` attached. Unchanged without a host part.
export const onHost = (facts: RunnerFacts, host: HostRoom | undefined, reservedBytes = 0): HereFacts => {
    if (host === undefined) {
        return facts;
    }
    const reportableBytes = facts.memoryReportableMb === undefined ? undefined : facts.memoryReportableMb * MB;
    const room = hostRoomMb(host, reservedBytes, reportableBytes);
    const own = facts.memoryFreeMb;
    return {
        ...facts,
        ...opt("memoryFreeMb", room === undefined ? own : own === undefined ? room : Math.min(own, room)),
        host: machineHostOf(host, own, reservedBytes, reportableBytes),
    };
};

// What the budget itself has free, before its host is asked.
const ownFreeMbOf = (snapshot: BudgetSnapshot): number | undefined =>
    snapshot.freeBytes === undefined ? undefined : Math.max(0, Math.floor(snapshot.freeBytes / MB));

// What the budget has free, never more than its host has room for (above).
const freeMbOf = (snapshot: BudgetSnapshot): number | undefined => {
    const own = ownFreeMbOf(snapshot);
    const { host, reportableBytes } = snapshot.reading;
    if (host === undefined) {
        return own;
    }
    const room = hostRoomMb(host, snapshot.reservedBytes, reportableBytes);
    return room === undefined ? own : own === undefined ? room : Math.min(own, room);
};

/** The computer under this machine in the figures its owner can check (offload.ts MachineHostSchema), and whether its room
 *  is what this machine's free memory came to; undefined where the reading has no host part. */
const hostOf = (snapshot: BudgetSnapshot | undefined): MachineHost | undefined => {
    const host = snapshot?.reading.host;
    if (snapshot === undefined || host === undefined) {
        return undefined;
    }
    return machineHostOf(host, ownFreeMbOf(snapshot), snapshot.reservedBytes, snapshot.reading.reportableBytes);
};

// The budget's own reading, not a second one: what the turn door admits by is what "free" means everywhere.
export const budgetFigures = (
    snapshot: BudgetSnapshot | undefined,
): Pick<RunnerFacts, "memoryFreeMb" | "memoryLimitMb" | "memoryReportableMb" | "memoryStall"> => {
    if (snapshot === undefined) {
        return {};
    }
    const limit = snapshot.reading.limitBytes;
    const reportable = snapshot.reading.reportableBytes;
    return {
        ...opt("memoryFreeMb", freeMbOf(snapshot)),
        ...opt("memoryLimitMb", limit === undefined || limit <= 0 ? undefined : Math.max(1, Math.round(limit / MB))),
        ...opt("memoryReportableMb", reportable === undefined ? undefined : mbOf(reportable)),
        memoryStall: snapshot.reading.stallPercent,
    };
};

// This sandbox's facts with the computer under it beside them (fleet-advice.ts readHere). What a runner answers its parent
// leaves the host out: the parent reads that computer from its own heartbeat (fleet-advice.ts readRunners). `agentsFit`:
// how many more agent turns nobody waits on the turn door admits now, beside what the turns running here may yet grow
// to (workload/leases/agent-leases.ts `fit`), where it measures that.
export type HereFacts = RunnerFacts & { readonly host?: MachineHost };

// Read the pause on every placement, even when the device inventory is still cached.
const usableGpus = async (sources: MachineFactsSources): Promise<GpuFacts> =>
    (await sources.gpuPause.reason()) === undefined ? (sources.gpus ?? cachedGpus)() : [];

// freeDiskMb is read where the workspace lives, which is the disk a turn actually fills.
const measured = async (
    workspaceRoot: string,
    sources: MachineFactsSources,
): Promise<{ readonly facts: RunnerFacts; readonly snapshot: BudgetSnapshot | undefined }> => {
    const os = sources.os?.() ?? (await realOs());
    const [disk, snapshot, pressure, gpus, nix] = await Promise.all([
        (sources.disk ?? realDisk)(workspaceRoot),
        // a budget that cannot read its files measures nothing, and the facts say so by omission.
        sources.budget.snapshot().catch(() => undefined),
        // a kernel without PSI reports no pressure, which the schema already reads as absent.
        (sources.pressure ?? readPressure)().catch(() => undefined),
        usableGpus(sources),
        // One small read off the profile's current generation. A profile that cannot be read says nothing of it, which
        // the schema reads as unknown: never as "none", which keeps work away (environment/nix/nix-runner-gap.ts).
        // unreadable is unknown, said by omission.
        (sources.nix ?? nixProfileProvenance)().then(
            (profile) => ({ nixPackages: [...(profile?.packages ?? [])], nixDeclarationHash: profile?.declarationHash ?? "" }),
            () => undefined,
        ),
    ]);
    const cores = Math.max(1, os.cores);
    const facts: RunnerFacts = {
        cpus: Math.max(1, Math.floor(cpuCapacity(os.schedulable ?? cores, os.quota))),
        ...opt("logicalCpus", os.schedulable === undefined && os.quota === undefined ? undefined : cores),
        ...opt("schedulableCpus", os.schedulable),
        ...opt("cpuQuotaCores", os.quota),
        ...opt("agentsFit", snapshot?.agents?.fit),
        memoryMb: Math.max(1, Math.round(os.totalMemoryBytes / MB)),
        freeDiskMb: disk === undefined ? 0 : Math.round(disk.freeBytes / MB),
        ...opt("diskRefusal", disk?.refusal),
        // OS load covers the whole host. A cgroup quota only limits this sandbox.
        load: Math.round((os.loadOne / cores) * 100) / 100,
        ...budgetFigures(snapshot),
        ...opt("cpuPressure", pressure?.cpu?.some),
        gpus,
        processor: process.arch,
        ...opt("nixPackages", nix?.nixPackages),
        ...opt("nixDeclarationHash", nix?.nixDeclarationHash),
    };
    return { facts, snapshot };
};

export const machineFacts = async (workspaceRoot: string, sources: MachineFactsSources): Promise<RunnerFacts> =>
    (await measured(workspaceRoot, sources)).facts;

export const hereFacts = async (workspaceRoot: string, sources: MachineFactsSources): Promise<HereFacts> => {
    const { facts, snapshot } = await measured(workspaceRoot, sources);
    return { ...facts, ...opt("host", hostOf(snapshot)) };
};
