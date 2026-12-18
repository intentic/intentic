import type { AddressInfo } from "node:net";
import { createAdaptorServer, type WebSocketServerLike } from "@hono/node-server";
import { MuxServerMessageSchema, readMuxDataFrame, STREAM_MUX_PATH } from "@intentic/sandbox-contract/protocol/stream-mux";
import { Hono } from "hono";
import { WebSocket } from "ws";
import type { AppEnv } from "../../app-env.js";
import { PeerDeflateServer } from "../peer-deflate.js";
import { dispatchStreamMux, type StreamMuxDeps, streamMuxRawRoutes } from "../stream-mux/stream-mux.routes.js";

// Run under Node by stream-mux.integration.test.ts: the socket a browser opens, through the same server the daemon is
// served by (netd-door.ts: @hono/node-server on ws, PeerDeflateServer), which Bun's own `ws` does not stand in for. Prints
// what each channel answered, and what a page of another origin was told.

const deps: StreamMuxDeps = { config: { webOrigin: "https://editor.test", sandbox: { publicUrl: "" } }, logger: { debug: () => undefined } };
const app = new Hono<AppEnv>();
app.get(STREAM_MUX_PATH, streamMuxRawRoutes(deps)["GET /system/mux"]);
app.get("/system/metrics", (c) => c.json({ listener: c.req.header("x-intentic-listener") ?? null, auth: c.req.header("authorization") ?? null }));
dispatchStreamMux(deps, async (request) => app.fetch(request));

// What node-server checks of the server it is handed (netd-door.ts hands it the same one): it upgrades nothing itself.
const upgradesNothing = (sockets: PeerDeflateServer): sockets is PeerDeflateServer & WebSocketServerLike => sockets.options.noServer === true;
const sockets = new PeerDeflateServer();
if (!upgradesNothing(sockets)) {
    throw new Error("the daemon's socket server upgrades by itself");
}
const server = createAdaptorServer({ fetch: app.fetch, websocket: { server: sockets } });
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
// SAFETY: a server listening on a TCP port reports an AddressInfo, never a pipe name.
const { port } = server.address() as AddressInfo;
const url = `ws://127.0.0.1:${String(port)}${STREAM_MUX_PATH}`;

const opened = (origin: string): Promise<WebSocket | string> =>
    new Promise((resolve) => {
        const socket = new WebSocket(url, { origin, headers: { "x-intentic-listener": "loopback" } });
        socket.once("open", () => resolve(socket));
        socket.once("unexpected-response", (_request, response) => resolve(`HTTP ${String(response.statusCode)}`));
        socket.once("error", (error) => resolve(error.message));
    });

const refused = await opened("https://elsewhere.example");
const socket = await opened("https://editor.test");
if (!(socket instanceof WebSocket)) {
    throw new Error(`the editor's own page could not open the socket: ${socket}`);
}

// Each channel's head status, its body as text, and whether it ended cleanly, by id.
const answers = new Map<number, { status?: number; refused?: string | undefined; body: string; ended?: boolean }>();
const done = new Promise<void>((resolve) => {
    socket.on("message", (data: Buffer, binary: boolean) => {
        if (binary) {
            const frame = readMuxDataFrame(new Uint8Array(data));
            const answer = answers.get(frame?.id ?? 0);
            if (answer !== undefined && frame !== undefined) {
                answer.body += new TextDecoder().decode(frame.payload);
            }
            return;
        }
        const message = MuxServerMessageSchema.parse(JSON.parse(data.toString("utf8")));
        if (message.op === "tick") {
            return;
        }
        const answer = answers.get(message.id) ?? { body: "" };
        answers.set(message.id, answer);
        if (message.op === "head") {
            answer.status = message.status;
            answer.refused = message.headers.find(([name]) => name === "x-intentic-mux")?.[1];
        } else {
            answer.ended = message.error === undefined;
        }
        if ([1, 2].every((id) => answers.get(id)?.ended !== undefined)) {
            resolve();
        }
    });
});
socket.send(JSON.stringify({ op: "open", id: 1, method: "GET", path: "/system/metrics", headers: [["authorization", "Bearer b"]] }));
socket.send(JSON.stringify({ op: "open", id: 2, method: "GET", path: "/health", headers: [] }));
await done;
socket.close();
server.close();
process.stdout.write(JSON.stringify({ refused, answers: Object.fromEntries(answers) }));
process.exit(0);
