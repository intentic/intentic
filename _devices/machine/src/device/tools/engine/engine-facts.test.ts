import { parseNvidiaSmi } from "@intentic/base/nvidia";
import { diskFromIc, engineHandsGpus, type EngineInfo, parseEngineInfo } from "./engine-facts.js";

const GIB = 1024 ** 3;
const WSL = "6.6.87.2-microsoft-standard-WSL2";

// The fields `docker info --format '{{json .}}'` carries that the facts read, as an engine on a WSL distro answers them.
const parsed = (fields: Record<string, unknown> = {}): EngineInfo | undefined =>
    parseEngineInfo(JSON.stringify({ MemTotal: 21 * GIB, NCPU: 16, DockerRootDir: "/var/lib/docker", OperatingSystem: "Ubuntu 24.04 LTS", KernelVersion: WSL, Runtimes: { runc: {} }, ...fields }));

// A client whose engine did not answer still prints its own half, with no memory or CPUs: no engine, not a tiny one.
test("an engine that named no memory or no CPUs is no engine", () => {
    expect(parsed()).toMatchObject({ memoryBytes: 21 * GIB, cpus: 16, dataRoot: "/var/lib/docker" });
    expect(parsed({ MemTotal: 0 })).toBeUndefined();
    expect(parseEngineInfo(JSON.stringify({ ServerErrors: ["Cannot connect to the Docker daemon"] }))).toBeUndefined();
    expect(parseEngineInfo("")).toBeUndefined();
});

test.each([
    ["nothing registered", { DiscoveredDevices: null }, false],
    ["an nvidia runtime", { Runtimes: { runc: {}, nvidia: { path: "nvidia-container-runtime" } } }, true],
    ["a CDI device", { DiscoveredDevices: [{ Source: "cdi", ID: "nvidia.com/gpu=0" }] }, true],
    ["Docker Desktop on WSL 2", { OperatingSystem: "Docker Desktop" }, true],
    // A VM with no GPU in it.
    ["Docker Desktop on a Mac", { OperatingSystem: "Docker Desktop", KernelVersion: "6.10.14-linuxkit" }, false],
])("%s: the engine can hand a container a GPU: %p", (_what, fields, hands) => {
    const info = parsed(fields);
    expect(info !== undefined && engineHandsGpus(info)).toBe(hands);
});

test("nvidia-smi names each GPU with its memory in MiB, and one whose memory the driver does not say keeps its name alone", () => {
    expect(parseNvidiaSmi("NVIDIA GeForce RTX 4070 Laptop GPU, 8188\r\nNVIDIA RTX A2000, [N/A]\n\n")).toEqual([
        { name: "NVIDIA GeForce RTX 4070 Laptop GPU", memoryBytes: 8188 * 1024 ** 2 },
        { name: "NVIDIA RTX A2000" },
    ]);
    expect(parseNvidiaSmi("NVIDIA-SMI has failed because it couldn't communicate with the NVIDIA driver.")).toEqual([]);
});

test("the disk is the room a process that is not root may still write, not the raw free space", () => {
    const measured = JSON.stringify({ engine: "intentic", state: "measured", level: "ok", totalBytes: 1000 * GIB, availableBytes: 300 * GIB, freeBytes: 350 * GIB, limitedBy: "disk" });
    expect(diskFromIc(measured, "/data")).toEqual({ path: "/data", freeBytes: 300 * GIB, totalBytes: 1000 * GIB });
    expect(diskFromIc(JSON.stringify({ engine: "dockerDesktop", state: "stopped", reason: "Docker Desktop is not running" }), "/data")).toBeUndefined();
});
