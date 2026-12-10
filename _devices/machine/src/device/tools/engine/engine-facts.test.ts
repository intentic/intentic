import { diskFromIc, engineHandsGpus, engineRoomLines, type EngineInfo, parseEngineInfo, parseNvidiaSmi } from "./engine-facts.js";

const GIB = 1024 ** 3;

// The fields `docker info --format '{{json .}}'` carries that the facts read, as an engine on a WSL distro answers them.
const info = (fields: Record<string, unknown>): string =>
    JSON.stringify({ MemTotal: 21.5 * GIB, NCPU: 16, DockerRootDir: "/var/lib/docker", OperatingSystem: "Ubuntu 24.04 LTS", KernelVersion: "6.6.87.2-microsoft-standard-WSL2", Runtimes: { runc: {}, "io.containerd.runc.v2": {} }, ...fields });

const parsed = (fields: Record<string, unknown> = {}): EngineInfo => {
    const read = parseEngineInfo(info(fields));
    if (read === undefined) {
        throw new Error("the sample did not read");
    }
    return read;
};

test("docker info gives the engine's size, its data root and what it can hand a container", () => {
    expect(parsed({ DiscoveredDevices: [{ Source: "cdi", ID: "nvidia.com/gpu=all" }] })).toEqual({
        memoryBytes: 21.5 * GIB,
        cpus: 16,
        dataRoot: "/var/lib/docker",
        runtimes: ["runc", "io.containerd.runc.v2"],
        cdiDevices: ["nvidia.com/gpu=all"],
        operatingSystem: "Ubuntu 24.04 LTS",
        kernel: "6.6.87.2-microsoft-standard-WSL2",
    });
});

// A client whose engine did not answer still prints its own half, with no memory or CPUs: no engine, not a tiny one.
test("an engine that named no memory or no CPUs is no engine", () => {
    expect(parseEngineInfo(info({ MemTotal: 0 }))).toBeUndefined();
    expect(parseEngineInfo(JSON.stringify({ ServerErrors: ["Cannot connect to the Docker daemon"] }))).toBeUndefined();
    expect(parseEngineInfo("")).toBeUndefined();
    expect(parseEngineInfo(info({ DockerRootDir: "" }))?.dataRoot).toBeUndefined();
});

test("a GPU is the engine's to hand over through a registered nvidia runtime, a CDI device, or Docker Desktop on WSL 2", () => {
    expect(engineHandsGpus(parsed())).toBe(false);
    expect(engineHandsGpus(parsed({ Runtimes: { runc: {}, nvidia: { path: "nvidia-container-runtime" } } }))).toBe(true);
    expect(engineHandsGpus(parsed({ DiscoveredDevices: [{ Source: "cdi", ID: "nvidia.com/gpu=0" }] }))).toBe(true);
    expect(engineHandsGpus(parsed({ DiscoveredDevices: null }))).toBe(false);
    expect(engineHandsGpus(parsed({ OperatingSystem: "Docker Desktop", KernelVersion: "6.6.87.2-microsoft-standard-WSL2" }))).toBe(true);
    // Docker Desktop on a Mac: a VM with no GPU in it.
    expect(engineHandsGpus(parsed({ OperatingSystem: "Docker Desktop", KernelVersion: "6.10.14-linuxkit" }))).toBe(false);
});

test("nvidia-smi names each GPU with its memory in MiB, and one whose memory the driver does not say keeps its name alone", () => {
    expect(parseNvidiaSmi("NVIDIA GeForce RTX 4070 Laptop GPU, 8188\r\nNVIDIA RTX A2000, [N/A]\n\n")).toEqual([
        { name: "NVIDIA GeForce RTX 4070 Laptop GPU", memoryBytes: 8188 * 1024 ** 2 },
        { name: "NVIDIA RTX A2000" },
    ]);
    expect(parseNvidiaSmi("")).toEqual([]);
    expect(parseNvidiaSmi("NVIDIA-SMI has failed because it couldn't communicate with the NVIDIA driver.")).toEqual([]);
});

test("ic's engine disk answer is the room a process that is not root may still write, at the data root docker named", () => {
    const measured = JSON.stringify({ engine: "intentic", state: "measured", level: "ok", totalBytes: 1000 * GIB, availableBytes: 300 * GIB, freeBytes: 350 * GIB, limitedBy: "disk" });
    expect(diskFromIc(`a warning ic printed first\n${measured}`, "/var/lib/docker")).toEqual({ path: "/var/lib/docker", freeBytes: 300 * GIB, totalBytes: 1000 * GIB });
    expect(diskFromIc(JSON.stringify({ engine: "dockerDesktop", state: "stopped", reason: "Docker Desktop is not running" }), "/var/lib/docker")).toBeUndefined();
    expect(diskFromIc("not json", "/var/lib/docker")).toBeUndefined();
});

test("describe says the engine's disk and GPUs where they were read, and nothing where they were not", () => {
    expect(engineRoomLines({})).toEqual([]);
    expect(engineRoomLines({ disk: { path: "/var/lib/docker", freeBytes: 300e9, totalBytes: 1000e9 }, gpus: [] })).toEqual([
        "Docker's disk: 300.0 GB free of 1000.0 GB (its data root /var/lib/docker): what a sandbox moved here would land on",
        "GPUs a sandbox can be given: none",
    ]);
    expect(engineRoomLines({ gpus: [{ name: "NVIDIA GeForce RTX 4070 Laptop GPU", memoryBytes: 8 * GIB }, { name: "NVIDIA RTX A2000" }] })).toEqual([
        "GPUs a sandbox can be given: NVIDIA GeForce RTX 4070 Laptop GPU (8.0 GiB), NVIDIA RTX A2000",
    ]);
});
