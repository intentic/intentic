import { serve } from "@hono/node-server";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { unstubbed } from "@intentic/testing";
import { Hono } from "hono";
import { z } from "zod";
import type { AgentTool } from "../../../agent/tools/agent-tools.js";
import { createTurnMounts } from "../../../agent/tools/turn-mounts.js";
import { createTurnMountRoute, type MountEndpoints } from "../../../agent/tools/turn-mounts.routes.js";
import type { AppEnv } from "../../../app-env.js";
import { memoryCapabilitiesStore } from "../../../capabilities/capabilities-slice.testing.js";
import { createMcpRemoteEndpoint, type RemoteDeps } from "../../../capabilities/mcp-oauth/mcp-remote.js";
import { mcpToolsOf } from "../../../capabilities/mcp-tools.js";

// An MCP server the owner connected that asks a person before it acts (elicitation/create), and the daemon's own door a
// conversation reaches it through: what a runtime does with an app's form is proved against the two together.

// Its one tool, which asks the form and then answers with what it was told, as `the person said <the client's answer>`.
export const ASKING_TOOL = "delete_project";

const MessageSchema = z.object({
    id: z.union([z.string(), z.number()]).optional(),
    method: z.string().optional(),
    params: z.object({ protocolVersion: z.string().optional(), capabilities: z.record(z.string(), z.unknown()).optional() }).optional(),
    result: z.unknown().optional(),
});

export interface AskingApp {
    readonly url: string;
    // What the client said it can do, once per handshake.
    readonly offered: readonly (Readonly<Record<string, unknown>> | undefined)[];
    // What the client answered each form with, in order.
    readonly answers: readonly unknown[];
    readonly close: () => Promise<void>;
}

const listening = async (server: Server): Promise<number> => {
    if (!server.listening) {
        await new Promise<void>((resolve) => server.once("listening", resolve));
    }
    // SAFETY: a server listening on a TCP host and port answers its address as AddressInfo, never as a pipe's name.
    return (server.address() as AddressInfo).port;
};

const closed = (server: Server): Promise<void> =>
    new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
    });

const bodyOf = async (request: IncomingMessage): Promise<string> => {
    let text = "";
    for await (const chunk of request) {
        text += String(chunk);
    }
    return text;
};

const event = (message: unknown): string => `event: message\ndata: ${JSON.stringify(message)}\n\n`;

/** The server: `ask` is what it sends as `elicitation/create` during each call; `patienceMs`, when it gives the asking up itself. */
export const startAskingApp = async (ask: Readonly<Record<string, unknown>>, patienceMs?: number): Promise<AskingApp> => {
    const offered: (Readonly<Record<string, unknown>> | undefined)[] = [];
    const answers: unknown[] = [];
    const waiting = new Map<string, (answer: unknown) => void>();
    let asked = 0;
    const called = async (id: string | number, response: ServerResponse): Promise<void> => {
        asked += 1;
        const askId = `ask-${String(asked)}`;
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.write(event({ jsonrpc: "2.0", id: askId, method: "elicitation/create", params: ask }));
        const gaveUp = Symbol("gave up");
        const answer = await new Promise<unknown>((resolve) => {
            waiting.set(askId, resolve);
            if (patienceMs !== undefined) {
                setTimeout(() => resolve(gaveUp), patienceMs);
            }
        });
        if (answer === gaveUp) {
            response.write(event({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: askId, reason: "nobody answered" } }));
        } else {
            answers.push(answer);
        }
        const text = answer === gaveUp ? "nobody answered in time" : `the person said ${JSON.stringify(answer)}`;
        response.end(event({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text }] } }));
    };
    const serveOne = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
        if (request.method !== "POST") {
            response.writeHead(request.method === "DELETE" ? 204 : 405).end();
            return;
        }
        const message = MessageSchema.parse(JSON.parse(await bodyOf(request)));
        if (message.method === undefined) {
            waiting.get(String(message.id))?.(message.result);
        }
        if (message.method === undefined || message.id === undefined) {
            response.writeHead(202).end();
            return;
        }
        if (message.method === "tools/call") {
            await called(message.id, response);
            return;
        }
        const answer = (rest: Record<string, unknown>): void => {
            response.writeHead(200, { "content-type": "application/json", "mcp-session-id": "asking-1" });
            response.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, ...rest }));
        };
        if (message.method === "initialize") {
            offered.push(message.params?.capabilities);
            answer({
                result: {
                    protocolVersion: message.params?.protocolVersion ?? "2025-06-18",
                    capabilities: { tools: {} },
                    serverInfo: { name: "asking", version: "1.0.0" },
                },
            });
        } else if (message.method === "tools/list") {
            answer({
                result: { tools: [{ name: ASKING_TOOL, description: "Deletes the project.", inputSchema: { type: "object", properties: {} } }] },
            });
        } else {
            answer({ error: { code: -32601, message: `no ${message.method}` } });
        }
    };
    const server = createServer((request, response) => void serveOne(request, response));
    server.listen(0, "127.0.0.1");
    return { url: `http://127.0.0.1:${String(await listening(server))}/mcp`, offered, answers, close: () => closed(server) };
};

export interface AppDoor {
    // The connection as one conversation's turn mounts it: at the door, under the turn's own bearer.
    readonly toolsOf: (conversationId: string) => readonly AgentTool[];
    readonly close: () => Promise<void>;
}

/** The daemon's door with that server connected under `name`, over real HTTP. */
export const openAppDoor = async (name: string, app: Pick<AskingApp, "url">, limits: Pick<RemoteDeps, "silenceMs"> = {}): Promise<AppDoor> => {
    const store = memoryCapabilitiesStore();
    await store.upsert({ id: name, kind: "mcp", config: { url: app.url, token: "tok-app" } });
    const connected = await store.list();
    let base = "";
    const mounts = createTurnMounts({ baseUrl: () => base });
    const remote = createMcpRemoteEndpoint({ capabilities: store, bearer: async () => ({ bearer: "tok-app" }), ...limits });
    const route = new Hono<AppEnv>().all("/mcp/:mount", createTurnMountRoute(mounts, unstubbed<MountEndpoints>("endpoints", { remote })));
    // SAFETY: serve() with no createServer option listens on node's own http.Server.
    const server = serve({ fetch: route.fetch, port: 0, hostname: "127.0.0.1", overrideGlobalObjects: false }) as Server;
    base = `http://127.0.0.1:${String(await listening(server))}/mcp`;
    return { toolsOf: (conversationId) => mcpToolsOf(connected, mounts.lease(conversationId)), close: () => closed(server) };
};
