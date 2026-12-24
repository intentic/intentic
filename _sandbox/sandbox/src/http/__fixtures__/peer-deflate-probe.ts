import http from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocket } from "ws";
import { liftBound } from "../message-bound.js";
import { HELLO_BYTES, MUX_MESSAGE_BYTES, PEER_DEFLATE, PeerDeflateServer, UNPROVEN_PER_CALLER } from "../peer-deflate.js";

// Run under Node by peer-deflate.integration.test.ts: Bun's own `ws` never negotiates an extension, so what this
// server agrees to is only observable on the runtime the daemon ships on. Prints, per path, the extensions the client
// was granted and whether a large frame came back whole; what became of frames past the bound a path starts under, before
// and after it was lifted; and how one caller's many sockets were answered.

const sockets = new PeerDeflateServer();
sockets.on("connection", (socket: WebSocket) => {
    socket.on("message", (data: Buffer, isBinary) => {
        if (data.toString("utf8", 0, 8) === "proven") {
            liftBound(socket);
        }
        socket.send(data, { binary: isBinary });
    });
    // A frame past the bound is the socket's own error, which closes it.
    socket.on("error", () => undefined);
});
const server = http.createServer();
server.on("upgrade", (request, socket, head) => {
    sockets.handleUpgrade(request, socket, head, (client) => sockets.emit("connection", client, request));
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
// SAFETY: a server listening on a TCP port reports an AddressInfo, never a pipe name.
const { port } = server.address() as AddressInfo;
const frame = JSON.stringify({ result: { content: [{ type: "text", text: "const value = 1;\n".repeat(20_000) }] } });

const probe = async (path: string): Promise<{ extensions: string; whole: boolean }> => {
    // Dialled as a runner dials its parent (runners/runner-link.ts), so both directions are deflated.
    const client = new WebSocket(`ws://127.0.0.1:${String(port)}${path}`, { perMessageDeflate: PEER_DEFLATE });
    await new Promise((resolve, reject) => {
        client.once("open", resolve);
        client.once("error", reject);
    });
    const echoed = new Promise<string>((resolve) => client.once("message", (data: Buffer) => resolve(data.toString("utf8"))));
    client.send(frame);
    const whole = (await echoed) === frame;
    client.close();
    return { extensions: client.extensions, whole };
};

const results: Record<string, { extensions: string; whole: boolean }> = {};
for (const path of ["/system/hosts/connect", "/system/runners/connect", "/browser/view", "/speech/listen", "/system/hosts/connect/extra"]) {
    results[path] = await probe(path);
}

// What comes back to `texts` sent one after another: how long each echo was, or the code the socket closed with.
const lengths = async (path: string, texts: readonly string[], deflated = true): Promise<number[]> => {
    const client = new WebSocket(`ws://127.0.0.1:${String(port)}${path}`, { perMessageDeflate: deflated ? PEER_DEFLATE : false });
    await new Promise((resolve) => client.once("open", resolve));
    client.on("error", () => undefined);
    const heard: number[] = [];
    for (const text of texts) {
        const answer = new Promise<number>((resolve) => {
            client.once("message", (data: Buffer) => resolve(data.length));
            client.once("close", resolve);
        });
        client.send(text);
        heard.push(await answer);
    }
    client.terminate();
    return heard;
};
const over = "x".repeat(HELLO_BYTES + 1);
const bounds = {
    stranger: await lengths("/system/hosts/connect", [over]),
    strangerRaw: await lengths("/system/hosts/connect", [over], false),
    proven: await lengths("/system/hosts/connect", ["proven", over]),
    provenRaw: await lengths("/system/hosts/connect", ["proven", over], false),
    mux: await lengths("/system/mux", ["x".repeat(MUX_MESSAGE_BYTES), "x".repeat(MUX_MESSAGE_BYTES + 1)]),
    media: await lengths("/browser/view", ["x".repeat(MUX_MESSAGE_BYTES + 1)]),
};

// One caller's sockets at a peer's door: 101 for each that opened, else the status it was turned away with.
const dial = (from: string): Promise<{ readonly client: WebSocket; readonly status: number }> =>
    new Promise((resolve) => {
        const client = new WebSocket(`ws://127.0.0.1:${String(port)}/system/hosts/connect`, { headers: { "cf-connecting-ip": from } });
        client.on("error", () => undefined);
        client.once("open", () => resolve({ client, status: 101 }));
        client.once("unexpected-response", (_request, response) => {
            response.resume();
            resolve({ client, status: response.statusCode ?? 0 });
        });
    });
const closed = (client: WebSocket): Promise<void> =>
    new Promise((resolve) => {
        client.once("close", () => resolve());
        client.close();
    });
const strangers = await Promise.all(Array.from({ length: UNPROVEN_PER_CALLER }, () => dial("203.0.113.9")));
const [first, second] = strangers;
if (first === undefined || second === undefined) {
    throw new Error("nobody dialled");
}
const turnedAway = (await dial("203.0.113.9")).status;
const elsewhere = (await dial("198.51.100.4")).status;
const heard = new Promise((resolve) => first.client.once("message", resolve));
first.client.send("proven");
await heard;
const afterOneProved = (await dial("203.0.113.9")).status;
const fullAgain = (await dial("203.0.113.9")).status;
await closed(second.client);
const afterOneLeft = (await dial("203.0.113.9")).status;
const crowd = { opened: strangers.filter(({ status }) => status === 101).length, turnedAway, elsewhere, afterOneProved, fullAgain, afterOneLeft };
for (const client of sockets.clients) {
    client.terminate();
}
sockets.close();
server.close();
process.stdout.write(JSON.stringify({ paths: results, bounds, crowd }));
