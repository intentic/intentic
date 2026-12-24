import { mkdtemp } from "node:fs/promises";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { AgentTurnSchema } from "@intentic/sandbox-contract/schemas/agent";
import { SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { unstubbed } from "@intentic/testing";
import { Hono } from "hono";
import { pino } from "pino";
import type { TurnContext } from "../../agent/providers/adapter.js";
import type { TurnHooks, TurnTools } from "../../agent/providers/agent-request.js";
import type { AgentTool } from "../../agent/tools/agent-tools.js";
import { createTurnMounts } from "../../agent/tools/turn-mounts.js";
import { createTurnMountRoute, daemonEndpoint, type MountEndpoints } from "../../agent/tools/turn-mounts.routes.js";
import type { AppEnv } from "../../app-env.js";
import { memoryBlocks } from "../../blocks/blocks-slice.testing.js";
import type { BrowserTurnTools } from "../../browser/tools/browser-tools.js";
import type { ParkedCards } from "../../conversations/actor/parked-cards.js";
import { memoryFleet } from "../../conversations/registry/agents-registry.testing.js";
import { turnRole } from "../../roles/roles.js";
import { type DaemonServersDeps, daemonServersFor } from "../../runtimes/daemon-tools/daemon-servers.js";

// The daemon's MCP door for one turn, served on loopback: the servers a planner mounts for a runtime that is not the
// Claude Code loop (daemon-servers.ts daemonServersFor), the policy gate among them, on the turn's own lease, reached over
// real HTTP with the turn's bearer. What planCodexTurn hands Codex, so its per-thread hooks reach the same gate a live
// turn's do: the tool list, the rulebook, secret references and the terminal rewrite all live there.

const NO_BROWSER: BrowserTurnTools = { servers: [], accounts: {}, ports: {}, passkeys: {} };
const OPEN = turnRole({ roles: [], actsAs: undefined, unattended: false });

// The deps the door's own servers read while a turn lists and calls them; anything else names itself if reached.
const doorDeps = (historyRoot: string): DaemonServersDeps =>
    unstubbed<DaemonServersDeps>("deps", {
        conversations: unstubbed<DaemonServersDeps["conversations"]>("conversations", { holdings: memoryFleet().conversations.holdings }),
        config: unstubbed<DaemonServersDeps["config"]>("config", { historyRoot }),
        usage: unstubbed<DaemonServersDeps["usage"]>("usage", { turns: async () => [] }),
        dependencies: unstubbed<DaemonServersDeps["dependencies"]>("dependencies", {}),
        agents: unstubbed<DaemonServersDeps["agents"]>("agents", { entry: () => undefined }),
        logger: pino({ level: "silent" }),
        blocks: memoryBlocks(),
    });

export interface Door {
    // What the planner adds to the request: the mounts, and the hooks the loop attaches to.
    readonly tools: readonly AgentTool[];
    readonly hooks: Pick<TurnHooks, "relay" | "editReviewers" | "turnChecks">;
    readonly close: () => Promise<void>;
}

export interface DoorTurn {
    readonly cwd: string;
    readonly conversationId: string;
    readonly cards: ParkedCards;
    readonly tools: Pick<TurnTools, "secrets">;
    readonly signal: AbortSignal;
}

export const openDoor = async (turn: DoorTurn): Promise<Door> => {
    let base = "";
    const mounts = createTurnMounts({ baseUrl: () => base });
    const app = new Hono<AppEnv>().all("/mcp/:mount", createTurnMountRoute(mounts, unstubbed<MountEndpoints>("endpoints", { daemon: daemonEndpoint })));
    const server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" });
    await new Promise((resolve) => server.once("listening", resolve));
    // SAFETY: a server listening on a TCP host and port answers its address as AddressInfo, never as a pipe's name.
    const { port } = server.address() as AddressInfo;
    base = `http://127.0.0.1:${String(port)}/mcp`;
    const lease = mounts.lease(turn.conversationId);
    const input = AgentTurnSchema.parse({ prompt: "conformance", conversationId: turn.conversationId });
    const context: TurnContext = {
        base: {
            execution: unstubbed("execution", {}),
            spec: { prompt: "conformance", cwd: turn.cwd, conversationId: turn.conversationId },
            policy: {},
            tools: turn.tools,
            hooks: { cards: turn.cards },
            signal: turn.signal,
        },
        attachmentPaths: [],
        localCwd: turn.cwd,
        effectiveCwd: turn.cwd,
        cliEnv: {},
        steering: undefined,
    };
    const built = daemonServersFor(doorDeps(await mkdtemp(join(tmpdir(), "conformance-door-"))), {
        input,
        context,
        role: OPEN,
        granted: [],
        settings: SandboxSettingsSchema.parse({}),
        mounted: { browser: NO_BROWSER, desktop: false, lease },
        gate: true,
    });
    return {
        tools: built.tools,
        hooks: built.hooks,
        close: async () => {
            lease.release();
            // SAFETY: serve() with no createServer option listens on node's own http.Server; a runtime's MCP client holds
            // keep-alive connections, which close() would otherwise wait out.
            (server as Server).closeAllConnections();
            await new Promise<void>((resolve) => server.close(() => resolve()));
        },
    };
};
