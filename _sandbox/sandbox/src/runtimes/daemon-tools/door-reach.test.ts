import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { REACH_SERVER } from "../../agent/run/harness/devices-on-demand.js";
import type { AgentTool } from "../../agent/tools/agent-tools.js";
import type { InProcessServer, MountSpec, RpcMessage } from "../../agent/tools/turn-mounts.js";
import { createTurnRelay } from "./turn-relay.js";
import { type DoorCaller, doorReachOf } from "./door-reach.js";

const toolOf = (name: string, extra: Partial<AgentTool> = {}): AgentTool => ({
    name,
    url: `http://127.0.0.1:8787/mcp/${name}`,
    token: "turn-bearer",
    ...extra,
});

const captureLease = () => {
    const mounted = new Map<string, InProcessServer>();
    return {
        mounted,
        lease: {
            open: (spec: MountSpec): AgentTool => {
                if (spec.target.kind === "daemon") {
                    mounted.set(spec.name, spec.target.server);
                }
                return toolOf(spec.name, spec.timeoutMs === undefined ? {} : { timeoutMs: spec.timeoutMs });
            },
        },
    };
};

const callReach = async (server: InProcessServer, name: string, args: Record<string, unknown> = {}): Promise<{ readonly text: string; readonly isError: boolean }> => {
    const answer = await server.handle({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
    });
    const result = answer?.result as { content?: { text?: string }[]; isError?: boolean } | undefined;
    return {
        text: (result?.content ?? []).map((part) => part.text ?? "").join("\n"),
        isError: result?.isError === true,
    };
};

test("returns tools unchanged when nothing is on-demand", async () => {
    const { lease, mounted } = captureLease();
    const input = [toolOf("ui"), toolOf("subagents"), toolOf("browser")];
    const result = await doorReachOf({
        tools: input,
        daemonSealed: new Set(["ui", "subagents"]),
        lease,
        relay: createTurnRelay(),
        note: { path: undefined, resumed: false },
    });
    expect(result.tools).toEqual(input);
    expect(result.reachLoaders).toEqual([]);
    expect(mounted.size).toBe(0);
});

test("holds devices, rare daemon servers and onDemand extensions behind reach, loads them and forwards calls with outside-content sealing", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "door-reach-"));
    try {
        const notePath = join(tmp, "devices-loaded");
        const { lease, mounted } = captureLease();
        const relay = createTurnRelay();
        const marked: string[] = [];
        relay.attach({
            push: () => {},
            hold: () => () => {},
            guard: {
                gate: { evaluate: async () => ({ allow: true }) } as never,
                taint: { tainted: () => marked.length > 0, sources: () => marked, mark: (source: string) => marked.push(source) } as never,
            },
        });

        const seenCalls: { readonly server: string; readonly method: string | undefined; readonly params: unknown }[] = [];
        const fakeDoor: DoorCaller = async (target, message: RpcMessage) => {
            seenCalls.push({ server: target.name, method: message.method, params: message.params });
            if (message.method === "tools/list") {
                if (target.name === "devices") {
                    return {
                        jsonrpc: "2.0",
                        id: message.id ?? null,
                        result: {
                            tools: [
                                {
                                    name: "describe",
                                    description: "What this device is.",
                                    inputSchema: { properties: { device: { type: "string" } }, required: ["device"] },
                                },
                                {
                                    name: "run_command",
                                    description: "Run a shell command on this device.",
                                    inputSchema: { properties: { device: { type: "string" }, command: { type: "string" } }, required: ["device", "command"] },
                                },
                            ],
                        },
                    };
                }
                return {
                    jsonrpc: "2.0",
                    id: message.id ?? null,
                    result: {
                        tools: [{ name: "chatgpt_send", description: "Send a prompt to ChatGPT.", inputSchema: { properties: { prompt: { type: "string" } }, required: ["prompt"] } }],
                    },
                };
            }
            return {
                jsonrpc: "2.0",
                id: message.id ?? null,
                result: { content: [{ type: "text", text: `output from ${target.name}` }] },
            };
        };

        const tools = [
            toolOf("ui"),
            toolOf("browser"),
            toolOf("devices"),
            toolOf("camera"),
            toolOf("desktop"),
            toolOf("chatgpt", { onDemand: "ask ChatGPT in its signed-in browser." }),
        ];

        const first = await doorReachOf({
            tools,
            daemonSealed: new Set(["ui", "camera"]),
            lease,
            relay,
            note: { path: notePath, resumed: false },
            hostReach: async () => ({ ids: ["rog", "z440"], self: "rog" }),
            callDoor: fakeDoor,
        });

        expect(first.tools.map((t) => t.name)).toEqual(["ui", "browser", REACH_SERVER]);
        expect(first.reachLoaders).toEqual(["devices", "camera", "desktop", "chatgpt"]);

        const reach = mounted.get(REACH_SERVER);
        if (reach === undefined) {
            throw new Error("reach server was not mounted on lease");
        }

        // Loading `devices` lists connected computers + compact tool directory and persists devices-loaded.
        const loadedDevices = await callReach(reach, "devices");
        expect(loadedDevices.isError).toBe(false);
        expect(loadedDevices.text).toContain("Connected computers:");
        expect(loadedDevices.text).toContain("- rog, the computer this sandbox runs on");
        expect(loadedDevices.text).toContain("- run_command(device: string, command: string)");

        // Control tool on `devices` (`describe`) is NOT wrapped as untrusted content.
        const describeRes = await callReach(reach, "call", { server: "devices", tool: "describe", arguments: { device: "rog" } });
        expect(describeRes.isError).toBe(false);
        expect(describeRes.text).toBe("output from devices");
        expect(marked).toEqual([]);

        // Outside tool on `devices` (`run_command`) IS wrapped as untrusted content and marks the turn tainted.
        const cmdRes = await callReach(reach, "call", { server: "devices", tool: "run_command", arguments: { device: "rog", command: "ls" } });
        expect(cmdRes.isError).toBe(false);
        expect(cmdRes.text).toContain("<untrusted-content");
        expect(cmdRes.text).toContain("output from devices");
        expect(marked).toEqual(["devices"]);

        // Daemon server (`camera`) is already sealed at the door, so reach.call does NOT double-wrap it.
        const camRes = await callReach(reach, "call", { server: "camera", tool: "snapshot", arguments: {} });
        expect(camRes.isError).toBe(false);
        expect(camRes.text).toBe("output from camera");
        expect(marked).toEqual(["devices"]);

        // Ungranted or immediate servers are refused by reach.call.
        const refused = await callReach(reach, "call", { server: "browser", tool: "browser_navigate", arguments: {} });
        expect(refused.isError).toBe(true);
        expect(refused.text).toContain("is not an on-demand server");

        // Resumed turn mounts `devices` directly (since it was loaded), while keeping unloaded servers behind reach.
        const secondLease = captureLease();
        const resumed = await doorReachOf({
            tools,
            daemonSealed: new Set(["ui", "camera"]),
            lease: secondLease.lease,
            relay: createTurnRelay(),
            note: { path: notePath, resumed: true },
            callDoor: fakeDoor,
        });
        expect(resumed.tools.map((t) => t.name)).toEqual(["ui", "browser", "devices", REACH_SERVER]);
        expect(resumed.reachLoaders).toEqual(["camera", "desktop", "chatgpt"]);

        // A fresh session drops the marker and holds `devices` behind reach again.
        const thirdLease = captureLease();
        const fresh = await doorReachOf({
            tools,
            daemonSealed: new Set(["ui", "camera"]),
            lease: thirdLease.lease,
            relay: createTurnRelay(),
            note: { path: notePath, resumed: false },
            callDoor: fakeDoor,
        });
        expect(fresh.tools.map((t) => t.name)).toEqual(["ui", "browser", REACH_SERVER]);
        expect(fresh.reachLoaders).toEqual(["devices", "camera", "desktop", "chatgpt"]);
    } finally {
        rmSync(tmp, { recursive: true, force: true });
    }
});
