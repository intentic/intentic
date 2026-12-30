import { parseJsonWith } from "@intentic/base/json";
import type { DeviceScopes } from "@intentic/sandbox-contract/schemas/capabilities";
import type { StackDiff, StackInspectToolArgs, StackStats } from "@intentic/sandbox-contract/schemas/device-stacks";
import { z } from "zod";
import { assertScope } from "../../policy.js";
import { stackConfig } from "./stack-config.js";
import { type CopyArchive, dockerArchive } from "./stack-archive.js";
import { stackFile, stackFiles } from "./stack-files.js";
import { answered, containerName, type ContainerRow, type Docker, findStack, labelledFiles, machineDocker, READ_TIMEOUT_MS } from "./stacks.js";

// Docker prints memory in IEC units (MiB) and I/O in SI units (MB). One side of a pair may be absent. It rounds to three
// digits, which prints 999.6 kB as 1e+03kB.
const bytesOf = (quantity: string): number | undefined => {
    const parts = /^(\d+(?:\.\d+)?(?:e\+\d+)?)\s*([kmgtpe]?)(i?)b$/i.exec(quantity.trim());
    if (parts === null) {
        return undefined;
    }
    const prefix = parts[2] ?? "";
    const power = prefix === "" ? 0 : "kmgtpe".indexOf(prefix.toLowerCase()) + 1;
    return Math.round(Number(parts[1]) * (parts[3] === "" ? 1000 : 1024) ** power);
};

const StatsRowSchema = z.object({
    Name: z.string(),
    CPUPerc: z.string(),
    MemUsage: z.string(),
    NetIO: z.string().catch(""),
    BlockIO: z.string().catch(""),
    PIDs: z.string().catch(""),
});

export const parseStats = (stdout: string, running: readonly ContainerRow[]): StackStats["services"] => {
    const byName = new Map(running.map((row) => [containerName(row), row.service]));
    const services: StackStats["services"] = [];
    for (const line of stdout.split(/\r?\n/)) {
        if (line.trim() === "") {
            continue;
        }
        const sample = parseJsonWith(line, StatsRowSchema);
        if (sample === undefined) {
            throw new Error("Docker returned an unreadable stats sample.");
        }
        const service = byName.get(sample.Name);
        if (service === undefined) {
            continue;
        }
        const cpuPercent = Number.parseFloat(sample.CPUPerc);
        const [memoryBytes, memoryLimitBytes] = sample.MemUsage.split("/").map(bytesOf);
        if (!Number.isFinite(cpuPercent) || memoryBytes === undefined) {
            throw new Error(`Docker did not report CPU and memory use for "${sample.Name}".`);
        }
        const [netRxBytes, netTxBytes] = sample.NetIO.split("/").map(bytesOf);
        const [blockReadBytes, blockWriteBytes] = sample.BlockIO.split("/").map(bytesOf);
        const pids = /^\d+$/.test(sample.PIDs) ? Number(sample.PIDs) : undefined;
        services.push({
            service,
            container: sample.Name,
            cpuPercent,
            memoryBytes,
            memoryLimitBytes,
            netRxBytes,
            netTxBytes,
            blockReadBytes,
            blockWriteBytes,
            pids,
        });
    }
    return services;
};

// Do not pass an empty argument or fall back to a name that another container could now have.
const containerId = (row: ContainerRow): string => {
    if (!/^[a-f0-9]+$/i.test(row.id)) {
        throw new Error(`Docker did not return a container id for "${row.service}".`);
    }
    return row.id;
};

const stackStats = async (rows: readonly ContainerRow[], docker: Docker): Promise<StackStats> => {
    const running = rows.filter((row) => row.state === "running" && row.service !== "");
    // With no arguments Docker would read every container on the engine, including other projects.
    if (running.length === 0) {
        return { at: Date.now(), services: [] };
    }
    const result = await docker(["stats", "--no-stream", "--format", "{{json .}}", ...running.map(containerId)], { timeoutMs: READ_TIMEOUT_MS });
    return { at: Date.now(), services: parseStats(answered("docker stats", result, READ_TIMEOUT_MS), running) };
};

const CHANGE_LIMIT = 2000;
export const parseDiff = (stdout: string): StackDiff => {
    const changes: StackDiff["changes"] = [];
    for (const line of stdout.split(/\r?\n/)) {
        const match = /^([ACD]) (\/.*)$/.exec(line);
        if (match?.[2] === undefined) {
            continue;
        }
        if (changes.length === CHANGE_LIMIT) {
            return { changes, truncated: true };
        }
        changes.push({ kind: match[1] === "A" ? "added" : match[1] === "C" ? "changed" : "deleted", path: match[2] });
    }
    return { changes, truncated: false };
};

// Use the same switch and owner lookup as stack_logs. Only ids returned by ps for this exact project and service reach
// Docker. When a service has replicas, prefer a running one, then the first by name so successive reads stay together.
export const stackInspect = async (
    { name, view, service, path }: StackInspectToolArgs,
    scopes: DeviceScopes,
    caller: string,
    docker: Docker = machineDocker,
    copy: CopyArchive = dockerArchive,
): Promise<string> => {
    assertScope(scopes, "shell");
    const { stack, containers } = await findStack(name, caller, docker);
    if (view === "stats" || view === "config") {
        if (service !== undefined || path !== undefined) {
            throw new Error(`The ${view} view takes just a stack name.`);
        }
        if (view === "stats") {
            return JSON.stringify(await stackStats(containers, docker));
        }
        return JSON.stringify(await stackConfig(labelledFiles(containers), stack.workingDir));
    }
    const [row] = containers
        .filter((container) => container.service !== "" && container.service === service)
        .toSorted((a, b) => Number(b.state === "running") - Number(a.state === "running") || a.container.localeCompare(b.container));
    if (row === undefined) {
        throw new Error(`There is no service called "${service ?? ""}" in the compose stack "${name}".`);
    }
    const id = containerId(row);
    if (view === "diff") {
        const result = await docker(["diff", id], { timeoutMs: READ_TIMEOUT_MS });
        return JSON.stringify(parseDiff(answered("docker diff", result, READ_TIMEOUT_MS)));
    }
    if (path === undefined) {
        throw new Error("Give an absolute path inside the container.");
    }
    return JSON.stringify(view === "file" ? await stackFile(id, path, copy) : await stackFiles(id, row.state, path, docker, copy));
};
