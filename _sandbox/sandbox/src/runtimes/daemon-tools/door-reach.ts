import { access, mkdir, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { errorMessage } from "@intentic/base/errors";
import { toolAnnotations } from "@intentic/sandbox-contract/peer-mcp-server";
import { DEVICES_SERVER } from "@intentic/sandbox-contract/policy/devices/device-tools";
import { z } from "zod";
import { otherRuntime, type RuntimeFacts } from "../../agent/prompt/guidance/guidance-facts.js";
import { devicesFull } from "../../agent/prompt/guidance/guidance-reach.js";
import { loadedNoteOf, purposeOf, REACH_SERVER } from "../../agent/run/harness/devices-on-demand.js";
import type { AgentTool } from "../../agent/tools/agent-tools.js";
import type { InProcessServer, RpcMessage, TurnLease } from "../../agent/tools/turn-mounts.js";
import { sdk } from "../../engines/claude-sdk.js";
import { outsideSourceOf, sealResult } from "../../guard/outside-results.js";
import type { HostDeviceReach } from "../../hosts/self-host.js";
import { opt } from "../../opt.js";
import { sdkServerDoor } from "./sdk-door.js";
import type { TurnRelay } from "./turn-relay.js";

// ON-DEMAND MCP SERVERS FOR DOOR-SERVED RUNTIMES (OpenCode, Codex, Pi).
//
// Claude Code holds `devices`, `camera`, `audio`, `desktop`, `images` and `contributes.tools.onDemand` extensions out of
// its initial tool list and adds them mid-turn via `Query.setMcpServers` (devices-on-demand.ts). Runtimes that reach MCP
// over HTTP (OpenCode, Codex, Pi) previously mounted all ~209 tools upfront (~53k tokens/turn, ~20.5k for `devices` alone).
//
// This module gives those runtimes the same savings over the existing MCP door:
// - Held servers remain leased on the daemon's MCP door (behind the turn's bearer), but are omitted from the initial
//   `tools.remote` list handed to the runtime.
// - A single compact `reach` server is mounted instead, exposing one loader tool per held server plus a universal `call`
//   dispatcher (`{ server, tool, arguments }`) so the model can inspect and invoke any held server immediately in the same
//   turn without requiring mid-turn MCP re-registration.
// - Loading a server also writes `<server>-loaded` beside the conversation unit (the same marker Claude uses), so a
//   resumed session mounts that server directly on subsequent turns.

// Generous timeout on `reach` calls: forwarded `devices` commands can run up to 10 minutes and ChatGPT calls up to 9 min.
const REACH_TIMEOUT_MS = 12 * 60_000;

/** Low-level JSON-RPC 2.0 call to a mounted door server; injectable in tests. */
export type DoorCaller = (tool: AgentTool, message: RpcMessage, signal?: AbortSignal) => Promise<RpcMessage>;

interface ListedTool {
    readonly name: string;
    readonly description?: string | undefined;
    readonly inputSchema?: {
        readonly properties?: Record<string, { readonly type?: string | readonly string[] | undefined; readonly enum?: readonly unknown[] | undefined }> | undefined;
        readonly required?: readonly string[] | undefined;
    } | undefined;
}

interface McpCallContent {
    readonly content: readonly { readonly type: string; readonly [key: string]: unknown }[];
    readonly isError?: boolean | undefined;
}

const ListedToolSchema = z.object({
    name: z.string(),
    description: z.string().optional(),
    inputSchema: z
        .object({
            properties: z
                .record(
                    z.string(),
                    z.object({
                        type: z.union([z.string(), z.array(z.string())]).optional(),
                        enum: z.array(z.unknown()).optional(),
                    }),
                )
                .optional(),
            required: z.array(z.string()).optional(),
        })
        .optional(),
});

const ToolsListResultSchema = z.object({ tools: z.array(ListedToolSchema) });

// The call's own signal, which the MCP server hands every handler: it ends when the client stops waiting for the answer.
const CallExtraSchema = z.object({ signal: z.instanceof(AbortSignal) });

const McpCallResultSchema = z.object({
    content: z.array(z.object({ type: z.string() }).passthrough()),
    isError: z.boolean().optional(),
});

// Parses either direct application/json or Streamable HTTP SSE (`data: {...}`) JSON-RPC responses from the MCP door.
const parseDoorBody = (contentType: string, body: string): RpcMessage => {
    if (!contentType.includes("text/event-stream")) {
        return JSON.parse(body) as RpcMessage;
    }
    let last: RpcMessage | undefined;
    for (const line of body.split(/\r?\n/u)) {
        if (!line.startsWith("data:")) {
            continue;
        }
        const payload = line.slice(5).trim();
        if (payload === "" || payload === "[DONE]") {
            continue;
        }
        try {
            const parsed = JSON.parse(payload) as RpcMessage;
            if (parsed.result !== undefined || parsed.error !== undefined) {
                last = parsed;
            }
        } catch {
            // allow(silent-catch): skip keepalive or non-JSON SSE lines while scanning for the JSON-RPC answer frame
        }
    }
    if (last === undefined) {
        throw new Error("MCP door SSE stream returned no JSON-RPC response");
    }
    return last;
};

// Default caller: talks directly to the turn's mounted loopback MCP door URL using the turn's bearer token, so secret
// masking, output cleaning, watchdog holds and role authorization all run identically to a direct runtime call.
const httpDoorCaller: DoorCaller = async (tool, message, signal) => {
    const response = await fetch(tool.url, {
        method: "POST",
        headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            ...(tool.token === undefined ? {} : { authorization: `Bearer ${tool.token}` }),
        },
        body: JSON.stringify(message),
        ...(signal === undefined ? {} : { signal }),
    });
    const text = await response.text();
    if (!response.ok) {
        throw new Error(`MCP door ${tool.name} returned HTTP ${String(response.status)}: ${text.slice(0, 200)}`);
    }
    return parseDoorBody(response.headers.get("content-type") ?? "", text);
};

// Compact one-line summary of one tool: `name(arg1: string, arg2?: number) — First sentence of description.`
const formatToolLine = (tool: ListedTool): string => {
    const props = tool.inputSchema?.properties ?? {};
    const required = new Set(tool.inputSchema?.required ?? []);
    const params = Object.entries(props).map(([name, schema]) => {
        const type = Array.isArray(schema.type) ? schema.type.join("|") : (schema.type ?? (schema.enum !== undefined ? "enum" : "any"));
        return `${name}${required.has(name) ? "" : "?"}: ${type}`;
    });
    const firstSentence = (tool.description ?? "").split(/\n+/u)[0]?.trim() ?? "";
    const clipped = firstSentence.length > 160 ? `${firstSentence.slice(0, 157)}…` : firstSentence;
    return `- ${tool.name}(${params.join(", ")})${clipped === "" ? "" : ` — ${clipped}`}`;
};

const reachLines = (reach: HostDeviceReach | undefined): string[] =>
    (reach?.ids ?? []).map((id) => {
        const machine = reach?.machines?.find((candidate) => candidate.id === id);
        const sides = machine === undefined ? "" : ` (environments ${machine.environments.map((environment) => environment.key).join(", ")})`;
        return `- ${id}${sides}${reach?.self === id ? ", the computer this sandbox runs on" : ""}`;
    });

const keptBy = async (path: string | undefined, resumed: boolean): Promise<boolean> => {
    if (path === undefined) {
        return false;
    }
    if (!resumed) {
        // allow(silent-catch): a stale marker left behind only mounts the server early on a later turn
        await rm(path, { force: true }).catch(() => undefined);
        return false;
    }
    return access(path).then(
        () => true,
        () => false,
    );
};

const recordLoaded = async (path: string | undefined): Promise<void> => {
    if (path === undefined) {
        return;
    }
    // allow(silent-catch): best-effort persistence so resumed sessions mount the server directly
    await mkdir(dirname(path), { recursive: true }).catch(() => undefined);
    // allow(silent-catch): as above
    await writeFile(path, `${new Date().toISOString()}\n`).catch(() => undefined);
};

// Wraps the `reach` server in a watchdog hold while forwarding calls.
const heldReach = (server: InProcessServer, relay: TurnRelay): InProcessServer => ({
    handle: async (message, signal) => {
        if (message.method !== "tools/call") {
            return server.handle(message, signal);
        }
        const release = relay.hold();
        try {
            return await server.handle(message, signal);
        } finally {
            release();
        }
    },
    close: server.close,
});

export interface DoorReachInput {
    readonly tools: readonly AgentTool[];
    // Names of daemon-built servers whose door endpoint ALREADY applies `sealedDoor` (so `reach.call` does not double-seal).
    readonly daemonSealed: ReadonlySet<string>;
    readonly lease: Pick<TurnLease, "open">;
    readonly relay: TurnRelay;
    readonly note: { readonly path: string | undefined; readonly resumed: boolean };
    readonly hostReach?: () => Promise<HostDeviceReach | undefined>;
    readonly runtime?: RuntimeFacts;
    readonly callDoor?: DoorCaller;
}

export interface DoorReachResult {
    readonly tools: readonly AgentTool[];
    readonly reachLoaders: readonly string[];
}

const isHeldServer = (tool: AgentTool): boolean => tool.name === DEVICES_SERVER || purposeOf(tool) !== undefined;

const descriptionFor = (tool: AgentTool, deviceIds: readonly string[]): string =>
    tool.name === DEVICES_SERVER
        ? `Lists the owner's computers${deviceIds.length === 0 ? "" : ` (${deviceIds.join(", ")})`} and loads the \`${DEVICES_SERVER}\` tools so you can invoke them via \`call\`.`
        : `Loads the \`${tool.name}\` tools so you can invoke them via \`call\`: ${purposeOf(tool) ?? tool.name}`;

/**
 * Splits a door-served turn's remote MCP servers into immediate servers and on-demand servers held behind a compact
 * `reach` MCP server (`devices`, `camera`, `audio`, `desktop`, `images`, and `onDemand` extensions).
 * Returns the original list untouched when nothing is held back.
 */
export const doorReachOf = async (input: DoorReachInput): Promise<DoorReachResult> => {
    const callDoor = input.callDoor ?? httpDoorCaller;
    const candidates = input.tools.filter(isHeldServer);
    if (candidates.length === 0) {
        return { tools: input.tools, reachLoaders: [] };
    }
    const notes = new Map(
        candidates.map((tool) => [tool.name, tool.name === DEVICES_SERVER ? input.note.path : loadedNoteOf(input.note.path, tool.name)]),
    );
    const keptFlags = await Promise.all(candidates.map((tool) => keptBy(notes.get(tool.name), input.note.resumed)));
    const keptNames = new Set(candidates.filter((_, index) => keptFlags[index] === true).map((tool) => tool.name));
    const held = candidates.filter((tool) => !keptNames.has(tool.name));
    if (held.length === 0) {
        return { tools: input.tools, reachLoaders: [] };
    }

    const heldByName = new Map(held.map((tool) => [tool.name, tool]));
    const immediate = input.tools.filter((tool) => !heldByName.has(tool.name));
    const hostInfo = heldByName.has(DEVICES_SERVER) && input.hostReach !== undefined ? await input.hostReach().catch(() => undefined) : undefined;
    const runtime = input.runtime ?? otherRuntime("shell");
    const cachedLists = new Map<string, readonly ListedTool[]>();
    let rpcSeq = 1;

    const listTools = async (target: AgentTool, signal?: AbortSignal): Promise<readonly ListedTool[]> => {
        const cached = cachedLists.get(target.name);
        if (cached !== undefined) {
            return cached;
        }
        const reply = await callDoor(target, { jsonrpc: "2.0", id: rpcSeq++, method: "tools/list", params: {} }, signal);
        if (reply.error !== undefined) {
            const message = typeof reply.error === "object" && reply.error !== null && "message" in reply.error ? String((reply.error as { message: unknown }).message) : JSON.stringify(reply.error);
            throw new Error(message);
        }
        const parsed = ToolsListResultSchema.safeParse(reply.result);
        const listed = parsed.success ? parsed.data.tools : [];
        cachedLists.set(target.name, listed);
        return listed;
    };

    const loaderTools = held.map((target) =>
        sdk().tool(
            target.name,
            descriptionFor(target, hostInfo?.ids ?? []),
            {},
            async (_args, extra) => {
                try {
                    const listed = await listTools(target, CallExtraSchema.safeParse(extra).data?.signal);
                    await recordLoaded(notes.get(target.name));
                    const header =
                        target.name === DEVICES_SERVER && hostInfo !== undefined && hostInfo.ids.length > 0
                            ? `Connected computers:\n${reachLines(hostInfo).join("\n")}\n` +
                              `Each has a skill of its own name with its rules and OS notes. \`describe\` reports its OS, folders and granted permissions.\n\n` +
                              `${devicesFull({ runtime }, { ...hostInfo, onDemand: false })}\n\n`
                            : "";
                    const body =
                        listed.length === 0
                            ? `The \`${target.name}\` server reported no tools right now.`
                            : `Loaded ${String(listed.length)} tool(s) from \`${target.name}\`. Invoke any of them now via \`call\` on this \`reach\` server with \`{ "server": "${target.name}", "tool": "<name>", "arguments": { ... } }\`:\n${listed.map(formatToolLine).join("\n")}`;
                    return { content: [{ type: "text" as const, text: `${header}${body}` }] };
                } catch (error) {
                    return {
                        content: [{ type: "text" as const, text: `Could not load \`${target.name}\`: ${errorMessage(error)}` }],
                        isError: true,
                    };
                }
            },
            { annotations: toolAnnotations("read") },
        ),
    );

    const callTool = sdk().tool(
        "call",
        `Invoke a tool on one of this turn's on-demand servers (${held.map((t) => t.name).join(", ")}). Call that server's loader tool first to see its tools and parameter names.`,
        {
            server: z.string().min(1).describe("The on-demand server name (e.g. devices, camera, audio, desktop, images)."),
            tool: z.string().min(1).describe("The tool name as listed by that server's loader."),
            arguments: z.record(z.string(), z.unknown()).optional().describe("JSON object of arguments for the tool."),
        },
        async (args, extra) => {
            const target = heldByName.get(args.server);
            if (target === undefined) {
                return {
                    content: [
                        {
                            type: "text" as const,
                            text: `"${args.server}" is not an on-demand server for this turn (available: ${held.map((t) => t.name).join(", ")}).`,
                        },
                    ],
                    isError: true,
                };
            }
            try {
                const reply = await callDoor(
                    target,
                    { jsonrpc: "2.0", id: rpcSeq++, method: "tools/call", params: { name: args.tool, arguments: args.arguments ?? {} } },
                    CallExtraSchema.safeParse(extra).data?.signal,
                );
                if (reply.error !== undefined) {
                    const message = typeof reply.error === "object" && reply.error !== null && "message" in reply.error ? String((reply.error as { message: unknown }).message) : JSON.stringify(reply.error);
                    return { content: [{ type: "text" as const, text: message }], isError: true };
                }
                const parsed = McpCallResultSchema.safeParse(reply.result);
                if (!parsed.success) {
                    return { content: [{ type: "text" as const, text: JSON.stringify(reply.result ?? null) }] };
                }
                let result: McpCallContent = parsed.data;
                // Preserve exact outside-content provenance sealing for non-daemon servers (daemon servers are already sealed at the door).
                if (!input.daemonSealed.has(target.name)) {
                    const syntheticName = `mcp__${target.name}__${args.tool}`;
                    const source = outsideSourceOf(syntheticName, args.arguments ?? {});
                    if (source !== undefined) {
                        input.relay.mark(source);
                        result = sealResult(syntheticName, result, source) as McpCallContent;
                    }
                }
                return {
                    content: result.content as { type: "text"; text: string }[],
                    ...opt("isError", result.isError),
                };
            } catch (error) {
                return {
                    content: [{ type: "text" as const, text: `Call to ${target.name}/${args.tool} failed: ${errorMessage(error)}` }],
                    isError: true,
                };
            }
        },
        // Whatever the server's own tool does, a command on the owner's computer among them.
        { annotations: toolAnnotations("destructive") },
    );

    const reachSdk = sdk().createSdkMcpServer({ name: REACH_SERVER, tools: [...loaderTools, callTool] });
    const reachDoor = heldReach(sdkServerDoor(reachSdk), input.relay);
    const reachTool = input.lease.open({ name: REACH_SERVER, target: { kind: "daemon", server: reachDoor }, timeoutMs: REACH_TIMEOUT_MS });
    return {
        tools: [...immediate, reachTool],
        reachLoaders: held.map((tool) => tool.name),
    };
};
