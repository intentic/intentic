import { DAEMON_DEVICE_TOOLS } from "@intentic/sandbox-contract/policy/devices/device-tools";
import { textResult, tool } from "@intentic/sandbox-contract/peer-mcp-server";
import { unstubbed } from "@intentic/testing";
import { z } from "zod";
import type { Services } from "../../composition.js";
import type { MountCall } from "../../agent/tools/turn-mounts.routes.js";
import type { RpcMessage } from "../../agent/tools/turn-mounts.js";
import { createDevicesEndpoint, type DevicesDeps, hostDevicesDeps } from "./devices-server.js";

const call: MountCall = { name: "devices", conversationId: "c1", signal: new AbortController().signal };
const target = { kind: "devices" as const, ids: ["rog", "omen"] };

const runCommand = {
    name: "run_command",
    description: "Run a command on this device.",
    inputSchema: { type: "object", properties: { command: { type: "string" }, timeoutMs: { type: "integer" } }, required: ["command"] },
};
const screenshot = { name: "screenshot", description: "The screen.", inputSchema: { type: "object", properties: {} } };

// A bridge per card that answers tools/list with what that card has and echoes a call back, recording what it was sent.
const bridge = (online: readonly string[], tools: Record<string, readonly object[]>) => {
    const sent: { id: string; message: RpcMessage }[] = [];
    const deps: DevicesDeps = {
        device: async ({ id }, message) => {
            sent.push({ id, message });
            if (message.method === "tools/list") {
                return { jsonrpc: "2.0", id: message.id ?? null, result: { tools: tools[id] ?? [] } };
            }
            if (!online.includes(id)) {
                return { jsonrpc: "2.0", id: message.id ?? null, error: { code: -32000, message: `"${id}" is not connected right now.` } };
            }
            return { jsonrpc: "2.0", id: message.id ?? null, result: { content: [{ type: "text", text: `ran on ${id}` }] } };
        },
        connected: async (ids) => ids.filter((id) => online.includes(id)),
        describe: async (ids) => ids.map((id) => `${id}: Windows`),
        remembered: () => undefined,
        unlisted: () => undefined,
    };
    return { deps, sent };
};

// The answer as text, whatever part of it carries the words.
const textOf = (answer: RpcMessage | undefined): string => JSON.stringify(answer ?? {});

test("lists each tool once, with a required device argument naming the granted computers", async () => {
    const { deps } = bridge(["rog", "omen"], { rog: [runCommand, screenshot], omen: [runCommand] });
    const answered = await createDevicesEndpoint(deps)(target, { jsonrpc: "2.0", id: 1, method: "tools/list" }, call);
    expect(answered).toMatchObject({
        result: {
            tools: [
                {
                    name: "run_command",
                    inputSchema: {
                        required: ["device", "command"],
                        // Bash's name for the deadline is listed beside timeoutMs on run_command alone.
                        properties: { device: { enum: ["rog", "omen"] }, command: { type: "string" }, timeout: { type: "integer" } },
                    },
                },
                // A tool only some computers have says where it is.
                { name: "screenshot", inputSchema: { properties: { device: { description: expect.stringContaining("Only on rog") } } } },
            ],
        },
    });
    expect(textOf(answered).match(/"timeout"/g)).toHaveLength(1);
});

test("routes a call to the named card without the device argument, reading run_command's timeout as timeoutMs", async () => {
    const { deps, sent } = bridge(["rog", "omen"], {});
    const answer = await createDevicesEndpoint(deps)(
        target,
        { jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "run_command", arguments: { device: "OMEN", command: "ls", timeout: 5000 } } },
        call,
    );
    expect(textOf(answer)).toContain("ran on omen");
    expect(sent).toEqual([
        {
            id: "omen",
            message: { jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "run_command", arguments: { command: "ls", timeoutMs: 5000 } } },
        },
    ]);
});

test("a tool with a device of its own lists it apart from the computer, and is sent it under its own name", async () => {
    const eject = {
        name: "os_drive_eject",
        inputSchema: { type: "object", properties: { device: { type: "string", description: "Like /dev/sdb1." } }, required: ["device"] },
    };
    const { deps: bridged, sent } = bridge(["rog"], { rog: [eject, screenshot] });
    const deps: DevicesDeps = { ...bridged, remembered: () => ({ jsonrpc: "2.0", result: { tools: [eject, screenshot] } }) };
    const answered = await createDevicesEndpoint(deps)(target, { jsonrpc: "2.0", id: 1, method: "tools/list" }, call);
    expect(answered).toMatchObject({
        result: {
            tools: [
                {
                    inputSchema: {
                        required: ["device", "target"],
                        properties: { device: { enum: ["rog", "omen"] }, target: { description: "Like /dev/sdb1." } },
                    },
                },
                {},
            ],
        },
    });
    const called = { name: "os_drive_eject", arguments: { device: "rog", target: "/dev/sdb1" } };
    await createDevicesEndpoint(deps)(target, { jsonrpc: "2.0", id: 2, method: "tools/call", params: called }, call);
    expect(sent.at(-1)?.message.params).toEqual({ name: "os_drive_eject", arguments: { device: "/dev/sdb1" } });
});

test("an unknown or missing device is a tool error naming the connected computers", async () => {
    const { deps, sent } = bridge(["rog"], {});
    const endpoint = createDevicesEndpoint(deps);
    const unknown = await endpoint(
        target,
        { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "describe", arguments: { device: "laptop" } } },
        call,
    );
    expect(unknown).toMatchObject({ result: { isError: true } });
    expect(textOf(unknown)).toContain(
        'No connected computer is named \\"laptop\\". Connected now: \\"rog\\"; granted to this turn: \\"rog\\", \\"omen\\".',
    );
    const missing = await endpoint(target, { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "describe", arguments: {} } }, call);
    expect(textOf(missing)).toContain("describe needs `device`");
    expect(sent).toEqual([]);
});

test("a disconnected computer keeps its bridge's own words, with where else a call could go", async () => {
    const { deps } = bridge(["rog"], {});
    const answered = await createDevicesEndpoint(deps)(
        target,
        { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "describe", arguments: { device: "omen" } } },
        call,
    );
    expect(answered?.error).toEqual({ code: -32000, message: '"omen" is not connected right now. Connected now: "rog".' });
});

// rog held its socket but answered nothing from 22:55 until its heartbeat dropped it 55 s later (2026-12-09), and the
// merged list waited on it: Claude Code gave up on the listing and plate-ryzc's turn had no device tools at all.
test("a computer that holds its socket but answers nothing is listed from what it said last, and the rest are not held", async () => {
    const { deps } = bridge(["rog", "omen"], { omen: [runCommand] });
    const unlisted: string[] = [];
    const wedged: DevicesDeps = {
        ...deps,
        device: async (card, message, asked) =>
            card.id === "rog" ? await new Promise<never>(() => undefined) : await deps.device(card, message, asked),
        remembered: (id) => (id === "rog" ? { jsonrpc: "2.0", result: { tools: [runCommand, screenshot] } } : undefined),
        unlisted: (id, reason) => unlisted.push(`${id}: ${reason}`),
    };
    const answered = await createDevicesEndpoint(wedged, 50)(target, { jsonrpc: "2.0", id: 1, method: "tools/list" }, call);
    expect(answered).toMatchObject({ result: { tools: [{ name: "run_command" }, { name: "screenshot" }] } });
    // What rog listed before still counts as rog's: run_command reads as on every computer.
    expect(textOf(answered)).not.toContain("Only on omen");
    expect(unlisted).toEqual(["rog: no answer within 50 ms; listed from what it said last"]);
});

test("a computer whose bridge throws, with nothing remembered, costs only its own tools", async () => {
    const { deps } = bridge(["rog", "omen"], { omen: [runCommand] });
    const failing: DevicesDeps = {
        ...deps,
        device: async (card, message, asked) =>
            card.id === "rog" ? await Promise.reject(new Error("enrollments unreadable")) : await deps.device(card, message, asked),
    };
    const answered = await createDevicesEndpoint(failing, 50)(target, { jsonrpc: "2.0", id: 1, method: "tools/list" }, call);
    // Every computer stays callable by name; a call to rog is answered by rog's bridge, as it would be offline.
    expect(answered).toMatchObject({
        result: { tools: [{ name: "run_command", inputSchema: { properties: { device: { enum: ["rog", "omen"] } } } }] },
    });
});

test("with no computer listing in time and none remembered, the listing ends with an error rather than waiting", async () => {
    const { deps } = bridge([], {});
    const silent: DevicesDeps = { ...deps, device: async () => await new Promise<never>(() => undefined) };
    const answered = await createDevicesEndpoint(silent, 50)(target, { jsonrpc: "2.0", id: 1, method: "tools/list" }, call);
    expect(answered?.error).toEqual({ code: -32000, message: '"rog" did not list its tools: no answer within 50 ms.' });
});

// What the daemon keeps about a computer is asked for when that computer is off, which is when no bridge lists anything.
test("a tool the daemon answers itself is listed and answered with every computer off, and reaches none of them", async () => {
    const { deps: bridged, sent } = bridge([], {});
    const kept = tool({
        name: "os_usage",
        description: "What used it.",
        effect: "read",
        input: z.object({ since: z.string().optional() }),
        run: async ({ since = "24h" }, id: string) => textResult(`${id} since ${since}`),
    });
    const off: DevicesDeps = { ...bridged, device: async () => await new Promise<never>(() => undefined) };
    const endpoint = createDevicesEndpoint({ ...off, own: [{ tool: kept, on: async (ids) => ids.filter((id) => id === "rog") }] }, 50);
    expect(await endpoint(target, { jsonrpc: "2.0", id: 1, method: "tools/list" }, call)).toMatchObject({
        result: {
            tools: [
                {
                    name: "os_usage",
                    annotations: { readOnlyHint: true },
                    inputSchema: { required: ["device"], properties: { device: { enum: ["rog", "omen"], description: "Only on rog." }, since: { type: "string" } } },
                },
            ],
        },
    });
    const asked = { name: "os_usage", arguments: { device: "Rog", since: "3h" } };
    const answered = await endpoint(target, { jsonrpc: "2.0", id: 2, method: "tools/call", params: asked }, call);
    expect(answered).toEqual({ jsonrpc: "2.0", id: 2, result: { content: [{ type: "text", text: "rog since 3h" }], isError: false } });
    expect(sent).toEqual([]);
    // With nothing to say of any of them it is not there, and the listing fails as it did.
    const none = createDevicesEndpoint({ ...off, own: [{ tool: kept, on: async () => [] }] }, 50);
    expect((await none(target, { jsonrpc: "2.0", id: 3, method: "tools/list" }, call))?.error).toEqual({ code: -32000, message: '"rog" did not list its tools: no answer within 50 ms.' });
});

test("the daemon's own tools are the ones the contract has a row for", () => {
    const { own } = hostDevicesDeps(unstubbed<Services>("services", { osUsage: unstubbed<Services["osUsage"]>("osUsage", {}) }), async () => undefined);
    expect(own?.map(({ tool: { name } }) => name).toSorted()).toEqual(Object.keys(DAEMON_DEVICE_TOOLS).toSorted());
});
