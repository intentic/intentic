import { access, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { McpServerConfig, McpSdkServerConfigWithInstance, Query } from "@anthropic-ai/claude-agent-sdk";
import { errorMessage } from "@intentic/base/errors";
import { isConversationId } from "@intentic/sandbox-contract/ids/conversation-ids";
import { toolAnnotations } from "@intentic/sandbox-contract/peer-mcp-server";
import { sdk } from "../../../engines/claude-sdk.js";
import { conversationUnit } from "../../../store/conversation-units.js";
import { DEVICES_SERVER } from "../../../peers/peer-tools.js";
import type { HostDeviceReach } from "../../../hosts/self-host.js";
import { opt } from "../../../opt.js";
import { claudeCodeRuntime } from "../../prompt/guidance/guidance-facts.js";
import { devicesFull } from "../../prompt/guidance/guidance-reach.js";
import { recordSdkToolSchemas } from "./sdk-tool-listing.js";

// THE OWNER'S COMPUTERS, LOADED WHEN A TURN NEEDS THEM. The `devices` server (hosts/devices/devices-server.ts) lists ~46 tools,
// about 11k tokens of schemas, which a Claude Code turn without tool search carried from its first request whether or
// not it ever touched a computer. A Claude turn granted devices instead starts with one small tool, `devices` on the
// `reach` server: it says which computers are connected and adds the `devices` server to the running session, so its
// tools are there for the rest of the turn and the session's later turns (devicesNoteOf below). The Claude Agent SDK
// adds a server mid-session with Query.setMcpServers, which is why this lives in the Claude harness only: the other
// runtimes (Codex, OpenCode, Cursor, ACP agents) are handed their MCP servers when they start and keep mounting
// `devices` from the first request.
//
// THE ONE PLACE A CLAUDE TURN IS TOLD HOW TO WORK ON THEM (2026-12-04). The computers used to be described three times on
// every request: the guidance paragraph, this tool's description, and each computer's own skill line in the skills list
// (seven of them, ~2K characters, in every prompt of a sandbox with seven computers). A device tool was called in about
// 28% of the turns that had one. So the description says only when to call it, the guidance points here, each skill line
// names its computer, and this tool's ANSWER carries the whole paragraph (guidance-reach.ts devicesFull: each computer's
// environments and shared paths, `devices copy`/`devices exec`/`gpu-run --on`, and that restarting THIS sandbox ends the
// turn), paid only by the turns that reach for a computer.

/** The server the loader rides on: `mcp__reach__devices`. */
export const REACH_SERVER = "reach";

type Running = {
    readonly setMcpServers?: Query["setMcpServers"];
    readonly mcpServerStatus?: Query["mcpServerStatus"];
    readonly reconnectMcpServer?: Query["reconnectMcpServer"];
};

// The running session and the servers it has, told once the SDK's query exists (claude-code-stream.ts streamSdk), again
// for each CLI a context prune restarts the turn in (prune/context-prune.ts), and as the loader adds `devices`. Starting
// is also when what each in-process server's tools cost is recorded (sdk-tool-listing.ts).
export interface SessionHandle {
    readonly started: (running: Running, servers: Record<string, McpServerConfig>) => void;
    // A server added to the running session, so the CLI a prune restarts starts with it rather than lose it mid-turn.
    readonly mounted: (name: string, config: McpServerConfig) => void;
    readonly current: () => { readonly running: Running; readonly servers: Record<string, McpServerConfig> } | undefined;
}

export const sessionHandle = (logsDir: string | undefined, conversationId: string | undefined): SessionHandle => {
    let held: { readonly running: Running; readonly servers: Record<string, McpServerConfig> } | undefined;
    return {
        started: (running, servers) => {
            held = { running, servers };
            // allow(silent-catch): the record is a measurement (diagnostics tools); failing to write it costs the turn nothing.
            void recordSdkToolSchemas(logsDir, conversationId, servers).catch(() => undefined);
        },
        mounted: (name, config) => {
            held = held === undefined ? undefined : { running: held.running, servers: { ...held.servers, [name]: config } };
        },
        current: () => held,
    };
};

// setMcpServers drops every in-process server the call leaves out, so each call names all of them again.
const sdkServersOf = (servers: Record<string, McpServerConfig>): Record<string, McpSdkServerConfigWithInstance> =>
    Object.fromEntries(Object.entries(servers).filter((entry): entry is [string, McpSdkServerConfigWithInstance] => entry[1].type === "sdk"));

// What the loader answers once the tools are there: which computer is which, then the paragraph a turn needs to work on
// them, written for this turn's runtime with the tools now loaded.
const loadedText = (reach: HostDeviceReach | undefined, ids: readonly string[], deferredTools: boolean): string =>
    `Connected computers:\n${reachLines(reach, ids).join("\n")}\n` +
    `Each has a skill of its own name with its rules and OS notes: read it, and call \`describe\` once there, before your first ` +
    `command on it. For "my machine" or "my PC" with several connected, pick by what the task needs and ask if unclear.\n\n${ 
    devicesFull({ runtime: claudeCodeRuntime(deferredTools) }, { ids, ...reach, onDemand: false })}`;

const reachLines = (reach: HostDeviceReach | undefined, ids: readonly string[]): string[] =>
    ids.map((id) => {
        const machine = reach?.machines?.find((candidate) => candidate.id === id);
        const sides = machine === undefined ? "" : ` (environments ${machine.environments.map((environment) => environment.key).join(", ")})`;
        return `- ${id}${sides}${reach?.self === id ? ", the computer this sandbox runs on" : ""}`;
    });

export interface DevicesOnDemand {
    // What the session is started with: every server but `devices`, and the loader in its place.
    readonly servers: Record<string, McpServerConfig>;
}

// ONCE LOADED, KEPT FOR THE SESSION'S LATER TURNS (2026-12-08). A turn resumes the session the turn before ran in, and
// that session still lists the `devices` tools its loader added. A later turn that started without them read to Claude
// Code as the server going away: it told the agent "The following MCP servers have disconnected … do not call these
// tools", and agents repeated that to the owner as the computers dropping out mid-turn and stopped working on them
// instead of calling the loader again (lamp-sywu, stamp-z6tz, fix-intentic-kji2dh3_24). So a conversation whose turn
// loaded them starts the later turns of that session with them mounted, the way the other runtimes always do.
// Noted in a file in the conversation's unit rather than in memory, which a daemon restart emptied and brought the
// "disconnected" note back on the next turn. A turn that starts a new session drops it, since that session never listed
// them. Per conversation rather than per session id: a pruned copy (prune/context-prune.ts) or a limit hand-off's
// (providers/limit-handoff.ts) goes on under a new id with the same transcript, the tools it listed included.

/** Where a conversation notes that its Claude session loaded `devices`: a file in its unit, beside its transcript. */
export const devicesNoteOf = (historyRoot: string, conversationId: string | undefined): string | undefined =>
    conversationId !== undefined && isConversationId(conversationId) ? join(conversationUnit(historyRoot, conversationId), "devices-loaded") : undefined;

// The conversation's note, and whether this turn resumes the session it is about.
export interface DevicesNote {
    readonly path: string | undefined;
    readonly resumed: boolean;
}

// MOUNTED IS NOT LISTED (2026-12-09). A session can hold `devices` while Claude Code has none of its tools: plate-ryzc's
// turn resumed with them mounted, the server's tools/list waited behind one computer that had stopped answering until
// the CLI gave up ("connected, but listing their tools failed: devices"), and the CLI never asked again. The loader saw
// the server mounted and answered as if the tools were there, so ToolSearch found none all turn. Now it asks the session
// what the server lists, and when that is nothing, reconnects it, which lists its tools again.
const relisted = async (running: Running): Promise<string | undefined> => {
    const { mcpServerStatus, reconnectMcpServer } = running;
    if (mcpServerStatus === undefined || reconnectMcpServer === undefined) {
        return undefined;
    }
    const statusOf = async () => (await mcpServerStatus.call(running)).find((server) => server.name === DEVICES_SERVER);
    const listed = (status: Awaited<ReturnType<typeof statusOf>>): boolean => status === undefined || (status.status === "connected" && (status.tools?.length ?? 0) > 0);
    try {
        if (listed(await statusOf())) {
            return undefined;
        }
        await reconnectMcpServer.call(running, DEVICES_SERVER);
        const after = await statusOf();
        return listed(after) ? undefined : `The devices server is mounted but lists no tools (${after?.status ?? "unknown"}${after?.error === undefined ? "" : `: ${after.error}`}); call devices again.`;
    } catch (error) {
        return `The devices server's tools could not be listed again: ${errorMessage(error)}`;
    }
};

// Whether the turn starts with `devices` mounted: read when it resumes the noted session, dropped when it starts a new one.
const keptBy = async (note: DevicesNote): Promise<boolean> => {
    if (note.path === undefined) {
        return false;
    }
    if (!note.resumed) {
        // allow(silent-catch): a note left standing only mounts them early in a later turn, which every other runtime does.
        await rm(note.path, { force: true }).catch(() => undefined);
        return false;
    }
    return access(note.path).then(
        () => true,
        () => false,
    );
};

/**
 * Holds the `devices` server out of a Claude turn's starting servers and mounts the loader in its place; a turn with no
 * devices granted is handed back as it was, and a turn resuming a session whose loader added them starts with them.
 */
export const devicesOnDemand = async (
    remote: Record<string, McpServerConfig>,
    session: SessionHandle,
    reach: HostDeviceReach | undefined,
    // Whether this turn's MCP schemas wait behind ToolSearch (TurnPolicy.toolSearch), which the answer's paragraph says.
    deferredTools = true,
    note: DevicesNote = { path: undefined, resumed: false },
): Promise<DevicesOnDemand> => {
    // Read or dropped before the grant is looked at: a new session started without them still never listed them.
    const kept = await keptBy(note);
    const { [DEVICES_SERVER]: devices, ...rest } = remote;
    if (devices === undefined) {
        return { servers: remote };
    }
    const ids = reach?.ids ?? [];
    // Asked of the session running now rather than kept in a flag: a context prune restarts the turn in a new CLI, which
    // has only the servers it was started with, and a flag set in the one before answered "loaded" there without them.
    const load = async (): Promise<string | undefined> => {
        const current = session.current();
        if (current?.servers[DEVICES_SERVER] !== undefined) {
            return await relisted(current.running);
        }
        const set = current?.running.setMcpServers;
        if (current === undefined || set === undefined) {
            return "The session is not running yet; call devices again.";
        }
        const result = await set.call(current.running, { ...sdkServersOf(current.servers), [DEVICES_SERVER]: devices });
        const error = result.errors[DEVICES_SERVER];
        if (error !== undefined) {
            return `The devices server did not connect: ${error}`;
        }
        session.mounted(DEVICES_SERVER, devices);
        if (note.path !== undefined) {
            // allow(silent-catch): unnoted, the next turn starts without them and its loader adds them again; this load stands.
            await writeFile(note.path, `${new Date().toISOString()}\n`).catch(() => undefined);
        }
        return undefined;
    };
    const loader = sdk().createSdkMcpServer({
        name: REACH_SERVER,
        alwaysLoad: true,
        tools: [
            sdk().tool(
                "devices",
                `The owner's computers (${ids.join(", ")}). Call it once before your first action on one (a command, a file, its ` +
                    `screen, a browser or phone on it, its sandboxes): it loads their \`mcp__${DEVICES_SERVER}__…\` tools for the rest ` +
                    `of this turn and answers how to work there.`,
                {},
                async () => {
                    const failed = await load();
                    return {
                        content: [
                            {
                                type: "text" as const,
                                text: failed ?? loadedText(reach, ids, deferredTools),
                            },
                        ],
                        ...opt("isError", failed === undefined ? undefined : true),
                    };
                },
                // Adds tools to this turn and lists the computers: nothing outside the session changes.
                { annotations: toolAnnotations("read") },
            ),
        ],
    });
    // The loader stays beside a kept server, so the turn's tool list matches the one before and its call still answers.
    return { servers: kept ? { ...rest, [DEVICES_SERVER]: devices, [REACH_SERVER]: loader } : { ...rest, [REACH_SERVER]: loader } };
};
