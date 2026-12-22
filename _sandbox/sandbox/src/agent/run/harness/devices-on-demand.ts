import { access, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { McpServerConfig, Query } from "@anthropic-ai/claude-agent-sdk";
import { errorMessage } from "@intentic/base/errors";
import { isConversationId } from "@intentic/sandbox-contract/ids/conversation-ids";
import { toolAnnotations } from "@intentic/sandbox-contract/peer-mcp-server";
import { DEVICES_SERVER } from "@intentic/sandbox-contract/policy/devices/device-tools";
import { sdk } from "../../../engines/claude-sdk.js";
import { conversationUnit } from "../../../store/conversation-units.js";
import type { HostDeviceReach } from "../../../hosts/self-host.js";
import { opt } from "../../../opt.js";
import { claudeCodeRuntime } from "../../prompt/guidance/guidance-facts.js";
import { devicesFull } from "../../prompt/guidance/guidance-reach.js";
import { recordSdkToolSchemas } from "./sdk-tool-listing.js";
import { type AgentTool, mcpServersOf } from "../../tools/agent-tools.js";
import type { AgentRequest, TurnTools } from "../../providers/agent-request.js";

// THE OWNER'S COMPUTERS, LOADED WHEN A TURN NEEDS THEM. The `devices` server (hosts/devices/devices-server.ts) lists ~46 tools,
// about 11k tokens of schemas, which a Claude Code turn without tool search carried from its first request whether or
// not it ever touched a computer. A Claude turn granted devices instead starts with one small tool, `devices` on the
// `reach` server: it says which computers are connected and adds the `devices` server to the running session, so its
// tools are there for the rest of the turn and the session's later turns (devicesNoteOf below). The Claude Agent SDK
// adds a server mid-session with Query.setMcpServers, which is why this lives in the Claude harness only: the other
// runtimes (Codex, OpenCode, Cursor, ACP agents) are handed their MCP servers when they start and keep mounting
// `devices` from the first request.
//
// The loader returns device environments, shared paths and available operations.
//
// THE SAME FOR EVERY RARELY USED SERVER (2026-12-19). A Claude Code turn carried the schemas of the owner's cameras (7
// tools, ~1.9k tokens), their sound (5, ~1.3k), this sandbox's desktop (8, ~1.6k), the picture model (1, ~0.3k) and any
// extension whose tools say they are rarely needed (`contributes.tools.onDemand`: ChatGPT, deployments, ~1.5k each) on
// every request, used or not. Each now waits behind a loader of its own name on the same `reach` server
// (`mcp__reach__camera`, …), a sentence long, which adds it the way `devices` is added; nothing a role grants is
// withheld, only listed later. The other runtimes still mount them from the first request.

/** The server the loader rides on: `mcp__reach__devices`. */
export const REACH_SERVER = "reach";

// Which servers those are is decided here, once, for the runner that holds them out (startingServersOf) and the prompt
// that names their loaders (heldServerNames): the daemon's own below by name, and an extension's by its manifest
// (`contributes.tools.onDemand`, carried on its mount as AgentTool.onDemand). `devices` keeps its own loader and answer.

/** A server a Claude turn starts without: `mcp__reach__<name>` adds it to the running session. */
export interface HeldServer {
    readonly name: string;
    readonly config: McpServerConfig;
    // What its tools are for, the end of its loader's one-line description.
    readonly purpose: string;
}

// The daemon's own rarely used servers, each with what its loader says it is for.
const HELD_DAEMON_SERVERS = new Map<string, string>([
    ["camera", "see through the owner's computers' cameras (snapshots, camera controls, watching for a change)."],
    ["audio", "hear the owner's computers (live transcripts of what they play or their microphones hear)."],
    ["desktop", "see and drive this sandbox's own virtual desktop (screenshots, windows, their controls, input)."],
    ["images", "draw a picture with a model of this sandbox that can."],
]);

// What a remote mount's loader says it is for, or undefined for one the turn starts with.
const purposeOf = (tool: AgentTool): string | undefined => tool.onDemand ?? HELD_DAEMON_SERVERS.get(tool.name);

/** The names of the servers this turn starts without, each loaded by `mcp__reach__<name>`, as the prompt names them. */
export const heldServerNames = (tools: Pick<TurnTools, "remote" | "sdkServers">): string[] => [
    ...(tools.remote ?? []).filter((tool) => purposeOf(tool) !== undefined).map((tool) => tool.name),
    ...Object.keys(tools.sdkServers ?? {}).filter((name) => HELD_DAEMON_SERVERS.has(name)),
];

/** A turn's servers as its CLI starts: the remote and in-process ones it starts with, and the ones held for a loader. */
export interface StartingServers {
    readonly remote: Record<string, McpServerConfig>;
    readonly sdk: Record<string, McpServerConfig>;
    readonly held: HeldServer[];
}

/** The turn's remote and in-process servers split into the ones it starts with and the ones it starts without. */
export const heldServersOf = (tools: Pick<TurnTools, "remote" | "sdkServers">): StartingServers => {
    const remote = mcpServersOf((tools.remote ?? []).filter((tool) => purposeOf(tool) === undefined));
    const heldRemote = (tools.remote ?? []).flatMap((tool): HeldServer[] => {
        const purpose = purposeOf(tool);
        const config = mcpServersOf([tool])[tool.name];
        return purpose === undefined || config === undefined ? [] : [{ name: tool.name, config, purpose }];
    });
    const entries = Object.entries(tools.sdkServers ?? {});
    const inProcess = Object.fromEntries(entries.filter(([name]) => !HELD_DAEMON_SERVERS.has(name)));
    const heldSdk = entries.flatMap(([name, config]): HeldServer[] => {
        const purpose = HELD_DAEMON_SERVERS.get(name);
        return purpose === undefined ? [] : [{ name, config, purpose }];
    });
    return { remote, sdk: inProcess, held: [...heldRemote, ...heldSdk] };
};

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
    // `added` names the servers setMcpServers put in this CLI, which a later call must name again to keep.
    readonly current: () =>
        | { readonly running: Running; readonly servers: Record<string, McpServerConfig>; readonly added: readonly string[] }
        | undefined;
}

export const sessionHandle = (logsDir: string | undefined, conversationId: string | undefined): SessionHandle => {
    let held: { readonly running: Running; readonly servers: Record<string, McpServerConfig>; readonly added: readonly string[] } | undefined;
    return {
        // A CLI a prune restarts is handed every server the one before had, added ones included, as its own.
        started: (running, servers) => {
            held = { running, servers, added: [] };
            // allow(silent-catch): the record is a measurement (diagnostics tools); failing to write it costs the turn nothing.
            void recordSdkToolSchemas(logsDir, conversationId, servers).catch(() => undefined);
        },
        mounted: (name, config) => {
            held = held === undefined ? undefined : { running: held.running, servers: { ...held.servers, [name]: config }, added: [...held.added, name] };
            // An in-process server a loader added is recorded as it joins; an HTTP one is recorded by the door when listed.
            // allow(silent-catch): the record is a measurement, as above.
            void recordSdkToolSchemas(logsDir, conversationId, { [name]: config }).catch(() => undefined);
        },
        current: () => held,
    };
};

// setMcpServers replaces every in-process server and every server an earlier call added with the set it is handed, so
// each call names all of those again; an HTTP server the session started with stays without being named.
const keptServersOf = (servers: Record<string, McpServerConfig>, added: readonly string[]): Record<string, McpServerConfig> =>
    Object.fromEntries(Object.entries(servers).filter(([name, config]) => config.type === "sdk" || added.includes(name)));

// What the loader answers once the tools are there: which computer is which, then the paragraph a turn needs to work on
// them, written for this turn's runtime with the tools now loaded.
const loadedText = (reach: HostDeviceReach | undefined, ids: readonly string[], deferredTools: boolean): string =>
    `Connected computers:\n${reachLines(reach, ids).join("\n")}\n` +
    `Each has a skill of its own name with its rules and OS notes. \`describe\` reports its OS, folders and granted permissions.\n\n${devicesFull(
        { runtime: claudeCodeRuntime(deferredTools) },
        { ids, ...reach, onDemand: false },
    )}`;

const reachLines = (reach: HostDeviceReach | undefined, ids: readonly string[]): string[] =>
    ids.map((id) => {
        const machine = reach?.machines?.find((candidate) => candidate.id === id);
        const sides = machine === undefined ? "" : ` (environments ${machine.environments.map((environment) => environment.key).join(", ")})`;
        return `- ${id}${sides}${reach?.self === id ? ", the computer this sandbox runs on" : ""}`;
    });

export interface DevicesOnDemand {
    // What the session is started with: every server but the held ones (`devices` and the rest), and the loader in their place.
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
    conversationId !== undefined && isConversationId(conversationId)
        ? join(conversationUnit(historyRoot, conversationId), `${DEVICES_SERVER}-loaded`)
        : undefined;

// Where the same conversation notes that its session loaded another held server: beside the devices note, one file a server.
const loadedNoteOf = (devicesNote: string | undefined, server: string): string | undefined =>
    devicesNote === undefined ? undefined : join(dirname(devicesNote), `${server}-loaded`);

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
const relisted = async (running: Running, name: string): Promise<string | undefined> => {
    const { mcpServerStatus, reconnectMcpServer } = running;
    if (mcpServerStatus === undefined || reconnectMcpServer === undefined) {
        return undefined;
    }
    const statusOf = async () => (await mcpServerStatus.call(running)).find((server) => server.name === name);
    const listed = (status: Awaited<ReturnType<typeof statusOf>>): boolean =>
        status === undefined || (status.status === "connected" && (status.tools?.length ?? 0) > 0);
    try {
        if (listed(await statusOf())) {
            return undefined;
        }
        await reconnectMcpServer.call(running, name);
        const after = await statusOf();
        return listed(after)
            ? undefined
            : `The ${name} server is mounted but lists no tools (${after?.status ?? "unknown"}${after?.error === undefined ? "" : `: ${after.error}`}); call ${name} again.`;
    } catch (error) {
        return `The ${name} server's tools could not be listed again: ${errorMessage(error)}`;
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

// What a held server's loader answers once its tools are there, as this turn's runtime lists them.
const heldLoadedText = (name: string, deferredTools: boolean): string =>
    deferredTools
        ? `The ${name} tools are loaded for the rest of this turn: ToolSearch \`+mcp__${name}__\` brings their schemas.`
        : `The ${name} tools are loaded for the rest of this turn (\`mcp__${name}__…\` in your tool list).`;

/**
 * Holds the `devices` server and every other `held` server out of a Claude turn's starting servers and mounts one loader
 * for each on `reach` in their place; a turn with none of them is handed back as it was, and a turn resuming a session
 * whose loader added one starts with it.
 */
export const devicesOnDemand = async (
    remote: Record<string, McpServerConfig>,
    session: SessionHandle,
    reach: HostDeviceReach | undefined,
    // Whether this turn's MCP schemas wait behind ToolSearch (TurnPolicy.toolSearch), which the answer's paragraph says.
    deferredTools = true,
    note: DevicesNote = { path: undefined, resumed: false },
    // The other servers this turn starts without, already left out of `remote` and the in-process ones (claude-code-runner.ts).
    held: readonly HeldServer[] = [],
): Promise<DevicesOnDemand> => {
    const { [DEVICES_SERVER]: devices, ...rest } = remote;
    const ids = reach?.ids ?? [];
    const all: readonly HeldServer[] = [...(devices === undefined ? [] : [{ name: DEVICES_SERVER, config: devices, purpose: "" }]), ...held];
    // Read or dropped before the grant is looked at: a new session started without them still never listed them.
    const notes = new Map(all.map((server) => [server.name, server.name === DEVICES_SERVER ? note.path : loadedNoteOf(note.path, server.name)]));
    const keptDevices = await keptBy(note);
    if (all.length === 0) {
        return { servers: remote };
    }
    const kept = await Promise.all(
        all.map(async (server) =>
            (server.name === DEVICES_SERVER ? keptDevices : await keptBy({ path: notes.get(server.name), resumed: note.resumed })) ? [server] : [],
        ),
    );
    // Asked of the session running now rather than kept in a flag: a context prune restarts the turn in a new CLI, which
    // has only the servers it was started with, and a flag set in the one before answered "loaded" there without them.
    const load = async ({ name, config }: HeldServer): Promise<string | undefined> => {
        const current = session.current();
        if (current?.servers[name] !== undefined) {
            return await relisted(current.running, name);
        }
        const set = current?.running.setMcpServers;
        if (current === undefined || set === undefined) {
            return `The session is not running yet; call ${name} again.`;
        }
        const result = await set.call(current.running, { ...keptServersOf(current.servers, current.added), [name]: config });
        const error = result.errors[name];
        if (error !== undefined) {
            return `The ${name} server did not connect: ${error}`;
        }
        session.mounted(name, config);
        const path = notes.get(name);
        if (path !== undefined) {
            // allow(silent-catch): unnoted, the next turn starts without them and its loader adds them again; this load stands.
            await writeFile(path, `${new Date().toISOString()}\n`).catch(() => undefined);
        }
        return undefined;
    };
    const loaderOf = (server: HeldServer) =>
        sdk().tool(
            server.name,
            server.name === DEVICES_SERVER
                ? `Loads the owner's computers (${ids.join(", ")}) and their \`mcp__${DEVICES_SERVER}__…\` tools for the rest ` +
                      `of this turn and reports their environments and operations.`
                : `Loads the \`mcp__${server.name}__…\` tools for the rest of this turn: ${server.purpose}`,
            {},
            async () => {
                const failed = await load(server);
                const loaded = server.name === DEVICES_SERVER ? loadedText(reach, ids, deferredTools) : heldLoadedText(server.name, deferredTools);
                return {
                    content: [{ type: "text" as const, text: failed ?? loaded }],
                    ...opt("isError", failed === undefined ? undefined : true),
                };
            },
            // Adds tools to this turn and lists what they reach: nothing outside the session changes.
            { annotations: toolAnnotations("read") },
        );
    const loader = sdk().createSdkMcpServer({ name: REACH_SERVER, alwaysLoad: true, tools: all.map(loaderOf) });
    // The loader stays beside a kept server, so the turn's tool list matches the one before and its call still answers.
    return { servers: { ...rest, ...Object.fromEntries(kept.flat().map((server) => [server.name, server.config])), [REACH_SERVER]: loader } };
};

/** A Claude turn's servers as its CLI starts them: the held ones behind their loaders on `reach` (`servers`, with the
 * remote ones it starts with), and the in-process ones it starts with (`sdk`). */
export const startingServersOf = async (
    request: Pick<AgentRequest, "tools" | "policy" | "spec">,
    session: SessionHandle,
): Promise<{ readonly servers: Record<string, McpServerConfig>; readonly sdk: Record<string, McpServerConfig> }> => {
    const starting = heldServersOf(request.tools);
    const note = { path: request.tools.devicesNote, resumed: request.spec.sessionId !== undefined };
    const { servers } = await devicesOnDemand(starting.remote, session, request.tools.hostDevices, request.policy.toolSearch === true, note, starting.held);
    return { servers, sdk: starting.sdk };
};
