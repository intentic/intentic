import type { DeviceStacks, HostStats, StackConfig, StackDiff, StackFile, StackFiles, StackStats } from "@intentic/sandbox-contract/schemas/device-stacks";
import type { DeviceFeature } from "@intentic/sandbox-contract/schemas/hosts";
import {
    deployDeviceStack,
    deviceHostStats,
    deviceStackConfig,
    deviceStackDiff,
    deviceStackFile,
    deviceStackFiles,
    deviceStackLogs,
    deviceStackOp,
    deviceStacks,
    deviceStackStats,
} from "./device-stacks.js";
import { STACK_DEVICE, stackDevice, type StackDeviceOptions } from "./device-stacks.testing.js";

// The stack routes' relay to a computer's own tools: what reaches the machine, and how each way a call can end reads to
// the board. Nothing here touches git or the disk; the deploy's packing is device-stacks.integration.test.ts's.

type Services = ReturnType<typeof stackDevice>["services"];

const shop = { id: STACK_DEVICE, name: "shop" };
const web = { ...shop, service: "web" };
const path = "/srv/log";

const list = (services: Services) => deviceStacks(services, STACK_DEVICE);
const restart = (services: Services) => deviceStackOp(services, { ...shop, op: "restart" });
const logs = (services: Services) => deviceStackLogs(services, shop);
const deploy = (services: Services) => deployDeviceStack(services, { ...shop, repo: "shop" });
const hostStats = (services: Services) => deviceHostStats(services, STACK_DEVICE);
const inspections = [
    (services: Services) => deviceStackStats(services, shop),
    (services: Services) => deviceStackConfig(services, shop),
    (services: Services) => deviceStackFiles(services, { ...web, path }),
    (services: Services) => deviceStackFile(services, { ...web, path }),
    (services: Services) => deviceStackDiff(services, web),
];

interface Unable {
    readonly why: string;
    readonly device: StackDeviceOptions;
    readonly calls: readonly (typeof list | typeof restart | typeof logs | typeof deploy | typeof hostStats | (typeof inspections)[number])[];
}
const only = (...features: DeviceFeature[]): StackDeviceOptions => ({ features });

test.each<Unable>([
    { why: "is not connected", device: { online: false }, calls: [list, restart, logs, deploy] },
    { why: "has no stack tools", device: only("programs"), calls: [list, restart, logs, deploy] },
    { why: "takes nothing this sandbox sends", device: only("stacks"), calls: [deploy] },
    { why: "says nothing of its disks", device: only("stacks"), calls: [hostStats] },
    { why: "cannot inspect a stack", device: only("stacks", "programs"), calls: inspections },
])("a computer that $why is refused before anything is asked of it", async ({ device, calls }) => {
    const { services, tools, staging } = stackDevice(device);
    for (const call of calls) {
        await expect(call(services)).rejects.toMatchObject({ code: "CONFLICT" });
    }
    expect([tools, staging]).toEqual([[], []]);
});

test("the machine's refusal reaches the board as FORBIDDEN, in the machine's own words", async () => {
    const said = 'Docker compose stacks need "Run commands" switched on for this sandbox on rog.';
    const { services } = stackDevice({ features: ["stacks", "programs", "stacks-inspect"], tool: async () => ({ text: said, refused: true }) });
    for (const call of [list, restart, logs, ...inspections]) {
        await expect(call(services)).rejects.toMatchObject({ code: "FORBIDDEN", message: said });
    }
});

test.each(['{"stacks":[]}', "docker: command not found", ""])("an answer that is not what the tool promises (%p) is a bad gateway", async (text) => {
    const { services } = stackDevice({ features: ["stacks", "stacks-inspect"], tool: async () => ({ text }) });
    await expect(list(services)).rejects.toMatchObject({ code: "BAD_GATEWAY" });
    await expect(deviceStackStats(services, shop)).rejects.toMatchObject({ code: "BAD_GATEWAY" });
});

test("a link that fails under a call says the call may have finished there all the same", async () => {
    const { services } = stackDevice({
        tool: async () => {
            throw new Error("WebSocket is not open: readyState 3 (CLOSED)");
        },
    });
    await expect(restart(services)).rejects.toMatchObject({ code: "BAD_GATEWAY", message: expect.stringContaining("may or may not have finished") });
});

test("each call reaches the machine's tool with just its inputs and answers what the machine said", async () => {
    const db = { service: "db", container: "shop-db-1", image: "postgres:17", state: "running" as const, status: "Up 3 hours" };
    const stacks: DeviceStacks = {
        root: "/home/me/.intentic/stacks",
        stacks: [{ name: "shop", status: "running(1)", configFiles: [], managed: true, sandbox: false, services: [db] }],
    };
    const host: HostStats = {
        disks: [{ role: "docker", path: "/var/lib/docker", totalBytes: 500e9, freeBytes: 20e9 }],
        memory: { totalBytes: 16e9, availableBytes: 3e9 },
        load: [0.5, 0.75, 1],
        cpus: 8,
    };
    const used = { cpuPercent: 1.2, memoryBytes: 150, memoryLimitBytes: 400, netRxBytes: 11, netTxBytes: 22, blockReadBytes: 33, blockWriteBytes: 44, pids: 2 };
    const stats: StackStats = { at: 123, services: [{ service: "web", container: "shop-web-1", ...used }] };
    const config: StackConfig = { files: [{ path: "/srv/compose.yaml", text: "services: {}", truncated: false }], env: [{ path: "/srv/.env", names: ["TOKEN"] }] };
    const files: StackFiles = { path, entries: [{ name: "current", kind: "link", size: 2, modifiedAt: 123, target: "01" }], truncated: true };
    const file: StackFile = { path, size: 3, binary: false, text: "ok\n", truncated: false };
    const diff: StackDiff = { changes: [{ kind: "changed", path }], truncated: false };
    const answers = [stacks, host, stats, config, files, file, diff].map((answer) => JSON.stringify(answer));
    const { services, tools } = stackDevice({ features: ["stacks", "host-stats", "stacks-inspect"], tool: async () => ({ text: answers.shift() ?? "printed\n" }) });

    expect([await list(services), await hostStats(services)]).toEqual([stacks, host]);
    for (const [inspect, answer] of [stats, config, files, file, diff].map((each, index) => [inspections[index], each] as const)) {
        expect(await inspect?.(services)).toEqual(answer);
    }
    expect(await deviceStackOp(services, { ...shop, op: "pull" })).toEqual({ output: "printed\n" });
    expect(await logs(services)).toEqual({ text: "printed\n" });
    await deviceStackLogs(services, { ...shop, tail: 50 });

    expect(tools.map((call) => [call.tool, call.args])).toEqual([
        ["list_stacks", {}],
        ["host_stats", {}],
        ["stack_inspect", { name: "shop", view: "stats" }],
        ["stack_inspect", { name: "shop", view: "config" }],
        ["stack_inspect", { name: "shop", view: "files", service: "web", path }],
        ["stack_inspect", { name: "shop", view: "file", service: "web", path }],
        ["stack_inspect", { name: "shop", view: "diff", service: "web" }],
        ["stack_action", { name: "shop", op: "pull" }],
        ["stack_logs", { name: "shop" }],
        ["stack_logs", { name: "shop", tail: 50 }],
    ]);
});

const LISTED = JSON.stringify({ root: "/srv", stacks: [] } satisfies DeviceStacks);
const USED = JSON.stringify({ disks: [], memory: { totalBytes: 2, availableBytes: 1 }, load: [0, 0, 0], cpus: 1 } satisfies HostStats);
const asPolled = (over: StackDeviceOptions = {}) =>
    stackDevice({ features: ["stacks", "programs", "host-stats"], tool: async ({ tool }) => ({ text: tool === "host_stats" ? USED : LISTED }), ...over });

test("the boards polling one computer share a read of its stacks and of its disks", async () => {
    const { services, tools } = asPolled();
    await Promise.all([list(services), list(services), hostStats(services), hostStats(services)]);
    await Promise.all([list(services), hostStats(services)]);
    expect(tools.map((call) => call.tool)).toEqual(["list_stacks", "host_stats"]);
    // Another daemon's hub reads for itself.
    const other = asPolled();
    await list(other.services);
    expect(other.tools).toHaveLength(1);
});

test("an op on a stack is in the very next listing, one that failed too, and leaves the disks' reading be", async () => {
    let refused = false;
    const { services, tools } = asPolled({ tool: async ({ tool }) => ({ text: tool === "host_stats" ? USED : LISTED, refused: refused && tool === "stack_action" }) });
    await Promise.all([list(services), hostStats(services)]);
    await restart(services);
    await list(services);
    refused = true;
    await expect(restart(services)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await Promise.all([list(services), hostStats(services)]);
    expect(tools.map((call) => call.tool)).toEqual(["list_stacks", "host_stats", "stack_action", "list_stacks", "stack_action", "list_stacks"]);
});

test("a computer that answers nothing twice is not asked by the next poll, which fails in the same words", async () => {
    const { services, tools } = asPolled({
        tool: async () => {
            throw new DOMException("The operation timed out.", "TimeoutError");
        },
    });
    for (let poll = 0; poll < 4; poll += 1) {
        await expect(list(services)).rejects.toMatchObject({ code: "BAD_GATEWAY", message: expect.stringContaining("did not answer") });
    }
    expect(tools).toHaveLength(2);
});
