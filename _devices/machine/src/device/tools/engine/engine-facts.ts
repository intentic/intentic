import { readdir, readFile, statfs } from "node:fs/promises";
import { platform } from "node:os";
import { runBounded } from "@intentic/base/process";
import { parseJsonWith } from "@intentic/base/json";
import type { DeviceFacts } from "@intentic/sandbox-contract/schemas/hosts";
import { z } from "zod";
import { diskAnswer } from "../../sandbox-rounds/host-reserve/host-reserve-plan.js";
import { runIcRead } from "../ic-serve/ic-read.js";
import { sharedReading } from "../listing/ic-readings.js";

/* THE DOCKER ENGINE'S ROOM, as `host.describe` reports it (describe.ts): its memory and CPUs (`engine`), the disk it keeps
   its data on (`disk`, 2026-12-09) and the GPUs it can hand a container (`gpus`, 2026-12-09), for a reshape asked in
   numbers this engine has and for the placement board to say whether a sandbox fits a computer before it is moved there.
   Every reading is cheap and bounded, kept FACTS_HELD_MS, and absent when it cannot be read, never guessed.
   - `engine` and the data root come from one `docker info`: on Windows and macOS the engine is a VM, another computer
     from this one's own /proc.
   - `disk` is said by the environment that can read it. Windows' own side asks ic (`ic engine disk --json`, the cheap
     read the host reserve makes every minute): it reads the intentic engine's or Docker Desktop's disk inside its WSL
     distro, capped by the Windows drive under the VHDX. A Linux host, or a WSL distro running its own dockerd, reads the
     data root's filesystem directly. A WSL distro whose docker reaches the engine Windows' side reads says nothing, and
     neither does a Mac (Docker Desktop's VM disk has no reading short of a container).
   - `gpus` are NVIDIA's (the only vendor `--gpus` hands over), named by `nvidia-smi`, and only where the engine says it
     can hand one over: a registered `nvidia` runtime, a CDI device it discovered, or Docker Desktop on WSL 2 (which
     passes the GPU through by itself). A registered runtime on a computer with no GPU proves nothing, and a GPU the
     engine cannot reach is no GPU for a sandbox, so it takes both. */

// (2026-11-24) The facts are asked at every hello and every two minutes on every link; what these read changes with a
// resized engine or a distro added, so they are kept this long.
export const FACTS_HELD_MS = 5 * 60_000;

// The fields of `docker info` this reads; everything else in it is left alone, and any of these may be missing from an
// older engine.
const DockerInfoSchema = z.object({
    MemTotal: z.number().optional(),
    NCPU: z.number().optional(),
    DockerRootDir: z.string().optional(),
    OperatingSystem: z.string().optional(),
    KernelVersion: z.string().optional(),
    Runtimes: z.record(z.string(), z.unknown()).optional(),
    // Docker 28.2 and later: the CDI devices it found (`nvidia.com/gpu=0`, `nvidia.com/gpu=all`).
    DiscoveredDevices: z.array(z.object({ Source: z.string().optional(), ID: z.string().optional() })).nullable().optional(),
});

export interface EngineInfo {
    readonly memoryBytes: number;
    readonly cpus: number;
    readonly dataRoot: string | undefined;
    readonly runtimes: readonly string[];
    readonly cdiDevices: readonly string[];
    readonly operatingSystem: string;
    readonly kernel: string;
}

/** `docker info --format '{{json .}}'` read; undefined where it named no memory or no CPUs (no engine answered). Pure. */
export const parseEngineInfo = (output: string): EngineInfo | undefined => {
    const info = parseJsonWith(output.trim(), DockerInfoSchema);
    const memoryBytes = info?.MemTotal ?? 0;
    const cpus = info?.NCPU ?? 0;
    if (info === undefined || memoryBytes <= 0 || cpus <= 0) {
        return undefined;
    }
    return {
        memoryBytes,
        cpus,
        dataRoot: info.DockerRootDir === undefined || info.DockerRootDir === "" ? undefined : info.DockerRootDir,
        runtimes: Object.keys(info.Runtimes ?? {}),
        cdiDevices: (info.DiscoveredDevices ?? []).flatMap((device) => (device.ID === undefined ? [] : [device.ID])),
        operatingSystem: info.OperatingSystem ?? "",
        kernel: info.KernelVersion ?? "",
    };
};

/** Whether the engine says it can hand a container an NVIDIA GPU with `--gpus`. Pure. */
export const engineHandsGpus = (info: EngineInfo): boolean =>
    info.runtimes.includes("nvidia") ||
    info.cdiDevices.some((id) => id.startsWith("nvidia.com/gpu")) ||
    (info.operatingSystem.includes("Docker Desktop") && /microsoft|wsl2/i.test(info.kernel));

type Gpus = NonNullable<DeviceFacts["gpus"]>;

const MIB = 1024 ** 2;

/**
 * `nvidia-smi --query-gpu=name,memory.total --format=csv,noheader,nounits`, one GPU a line: its name, a comma, its memory
 * in MiB (`[N/A]` where the driver does not say, which leaves the memory out). Pure.
 */
export const parseNvidiaSmi = (output: string): Gpus =>
    output
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line !== "")
        .flatMap((line) => {
            const comma = line.lastIndexOf(",");
            const name = (comma < 0 ? line : line.slice(0, comma)).trim();
            const mib = comma < 0 ? Number.NaN : Number(line.slice(comma + 1).trim());
            if (name === "" || name.startsWith("NVIDIA-SMI has failed")) {
                return [];
            }
            return [Number.isFinite(mib) && mib > 0 ? { name, memoryBytes: mib * MIB } : { name }];
        });

/** The engine's disk off ic's `engine disk --json` answer, at the data root docker named. Pure. */
export const diskFromIc = (output: string, path: string): DeviceFacts["disk"] => {
    const answer = diskAnswer(output);
    if (answer?.state !== "measured" || answer.totalBytes === undefined || answer.availableBytes === undefined || answer.totalBytes <= 0) {
        return undefined;
    }
    // What a process that is not root may still write, capped by the Windows drive under the VHDX: where a sandbox stops.
    return { path, freeBytes: answer.availableBytes, totalBytes: answer.totalBytes };
};

const READ_TIMEOUT_MS = 5_000;
// ic reads the disk through wsl.exe, which retries once on its own service timing out.
const IC_DISK_TIMEOUT_MS = 30_000;

const readEngineInfo = async (): Promise<EngineInfo | undefined> => {
    const ran = await runBounded("docker", ["info", "--format", "{{json .}}"], { timeoutMs: READ_TIMEOUT_MS });
    return ran.exitCode === 0 ? parseEngineInfo(ran.stdout.text) : undefined;
};

const engineInfoReading = sharedReading(readEngineInfo, { heldMs: FACTS_HELD_MS, dropOnIcChange: false });

/** How big the Docker engine is, the ceiling every sandbox is bounded by (the WSL guest, the Desktop VM, or the host). */
export const engineFacts = async (): Promise<DeviceFacts["engine"]> => {
    const info = await engineInfoReading.get();
    return info === undefined ? undefined : { memoryBytes: info.memoryBytes, cpus: info.cpus };
};

// The pidfiles a system dockerd and a rootless one write.
const pidfiles = (): string[] => [
    "/var/run/docker.pid",
    "/run/docker.pid",
    ...(process.env["XDG_RUNTIME_DIR"] === undefined ? [] : [`${process.env["XDG_RUNTIME_DIR"]}/docker.pid`]),
];

// allow(silent-catch): a process gone between the listing and this read, or one not ours to read, is not a dockerd.
const isDockerd = async (pid: string): Promise<boolean> => (await readFile(`/proc/${pid}/comm`, "utf8").catch(() => "")).trim() === "dockerd";

// Whether the engine runs in this environment's own process table, so its data root is a folder here: a Linux host, or
// a WSL distro with its own dockerd. A distro whose docker reaches Docker Desktop's or the intentic engine's sees none.
const dockerdHere = async (): Promise<boolean> => {
    for (const file of pidfiles()) {
        // allow(silent-catch): a pidfile that is not there is a dockerd that did not write one; the /proc walk below looks.
        const pid = (await readFile(file, "utf8").catch(() => "")).trim();
        // in order: the first pidfile naming a live dockerd answers
        if (/^\d+$/.test(pid) && (await isDockerd(pid))) {
            return true;
        }
    }
    // allow(silent-catch): no /proc to read (not Linux) is no dockerd here, so no disk is said, never a wrong one.
    const pids = (await readdir("/proc").catch((): string[] => [])).filter((entry) => /^\d+$/.test(entry));
    for (let at = 0; at < pids.length; at += 64) {
        // in batches: a server's thousand processes read at once would spend its file descriptors
        const found = await Promise.all(pids.slice(at, at + 64).map(isDockerd));
        if (found.includes(true)) {
            return true;
        }
    }
    return false;
};

const readEngineDisk = async (): Promise<DeviceFacts["disk"]> => {
    const info = await engineInfoReading.get();
    if (info === undefined) {
        return undefined;
    }
    const path = info.dataRoot ?? "/var/lib/docker";
    if (platform() === "win32") {
        // allow(silent-catch): an ic that could not answer leaves `disk` absent, which the board reads as "not reported".
        const ran = await runIcRead(["engine", "disk", "--json"], IC_DISK_TIMEOUT_MS).catch(() => undefined);
        return ran === undefined || ran.code !== 0 ? undefined : diskFromIc(ran.output, path);
    }
    if (platform() !== "linux" || info.dataRoot === undefined || !(await dockerdHere())) {
        return undefined;
    }
    // allow(silent-catch): a data root this environment cannot stat leaves `disk` absent ("not reported"), never guessed.
    const volume = await statfs(info.dataRoot).catch(() => undefined);
    return volume === undefined || volume.blocks <= 0 ? undefined : { path, freeBytes: volume.bavail * volume.bsize, totalBytes: volume.blocks * volume.bsize };
};

const engineDiskReading = sharedReading(readEngineDisk, { heldMs: FACTS_HELD_MS, dropOnIcChange: false });

/** The disk the engine keeps its data on, where this environment can read it (the module comment says which). */
export const engineDisk = async (): Promise<DeviceFacts["disk"]> => await engineDiskReading.get();

// Where nvidia-smi is when it is not on PATH: WSL's copy of the Windows driver's, and the driver's own on Windows.
const nvidiaSmiCandidates = (): string[] =>
    platform() === "win32"
        ? ["nvidia-smi", "C:\\Windows\\System32\\nvidia-smi.exe", "C:\\Program Files\\NVIDIA Corporation\\NVSMI\\nvidia-smi.exe"]
        : ["nvidia-smi", "/usr/lib/wsl/lib/nvidia-smi"];

// nvidia-smi answers in a fraction of a second; a driver that is wedged makes it hang, and that must not hold the facts.
const NVIDIA_SMI_TIMEOUT_MS = 5_000;

const readGpus = async (): Promise<DeviceFacts["gpus"]> => {
    const info = await engineInfoReading.get();
    if (info === undefined) {
        return undefined;
    }
    if (!engineHandsGpus(info)) {
        return [];
    }
    for (const command of nvidiaSmiCandidates()) {
        // in order: the first nvidia-smi that exists answers
        const ran = await runBounded(command, ["--query-gpu=name,memory.total", "--format=csv,noheader,nounits"], { timeoutMs: NVIDIA_SMI_TIMEOUT_MS });
        if (ran.spawnError !== undefined) {
            continue;
        }
        // Hung: the driver is in trouble, which is not the same as no GPU.
        if (ran.timedOut) {
            return undefined;
        }
        return ran.exitCode === 0 ? parseNvidiaSmi(ran.stdout.text) : [];
    }
    // No nvidia-smi anywhere: no NVIDIA driver, whatever runtime the engine has registered.
    return [];
};

const gpusReading = sharedReading(readGpus, { heldMs: FACTS_HELD_MS, dropOnIcChange: false });

/** The GPUs the engine can hand a container: [] where it looked and found none, undefined where no engine answered. */
export const engineGpus = async (): Promise<DeviceFacts["gpus"]> => await gpusReading.get();

const GB = 1000 ** 3;
const GIB = 1024 ** 3;

/** The lines describe adds about the engine's disk and GPUs, where they were read. Pure. */
export const engineRoomLines = (facts: Pick<DeviceFacts, "disk" | "gpus">): string[] => [
    ...(facts.disk === undefined
        ? []
        : [`Docker's disk: ${(facts.disk.freeBytes / GB).toFixed(1)} GB free of ${(facts.disk.totalBytes / GB).toFixed(1)} GB (its data root ${facts.disk.path}): what a sandbox moved here would land on`]),
    ...(facts.gpus === undefined
        ? []
        : [
              facts.gpus.length === 0
                  ? "GPUs a sandbox can be given: none"
                  : `GPUs a sandbox can be given: ${facts.gpus.map((gpu) => (gpu.memoryBytes === undefined ? gpu.name : `${gpu.name} (${(gpu.memoryBytes / GIB).toFixed(1)} GiB)`)).join(", ")}`,
          ]),
];
