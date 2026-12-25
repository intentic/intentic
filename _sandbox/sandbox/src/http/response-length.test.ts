import { createServer, request, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { watchResponseLength } from "./response-length.js";

// A real Node server, since the point is what reaches the socket: `answer` writes the response under the watch.
const serving = async (answer: (response: ServerResponse) => void): Promise<unknown[]> => {
    const seen: unknown[] = [];
    let closed = (): void => {};
    const done = new Promise<void>((resolve) => {
        closed = resolve;
    });
    const server = createServer((incoming: IncomingMessage, outgoing: ServerResponse) => {
        watchResponseLength(outgoing, incoming.method ?? "GET", (mismatch) => seen.push(mismatch));
        outgoing.once("close", () => setImmediate(closed));
        answer(outgoing);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    // SAFETY: a server listening on a TCP port answers its address as AddressInfo.
    const { port } = server.address() as AddressInfo;
    // The client hangs up on the first bytes: a browser waiting on a short body gives up the same way, only later.
    const client = request({ port, host: "127.0.0.1", agent: false }, (response) => {
        response.once("data", () => setImmediate(() => client.destroy()));
    });
    client.on("error", () => {});
    client.end();
    await done;
    server.close();
    return seen;
};

test("an answer ended short of its declared length is reported, with the encoding it claimed", async () => {
    const seen = await serving((outgoing) => {
        outgoing.writeHead(200, { "content-type": "application/json", "content-encoding": "zstd", "content-length": "100" });
        outgoing.end(Buffer.alloc(10));
    });
    expect(seen).toEqual([{ declared: 100, sent: 10, encoding: "zstd", aborted: expect.any(Boolean) }]);
});

test.each([
    ["one piece", { "content-length": "5" }, ["hello"]],
    ["many", { "content-length": "6" }, ["abc", "def"]],
    ["a stream with no declared length", { "content-type": "text/event-stream" }, ["data: 1\n\n"]],
] as const)("an answer that kept its word is nothing: %s", async (_name, headers, pieces) => {
    const seen = await serving((outgoing) => {
        outgoing.writeHead(200, headers);
        for (const piece of pieces) {
            outgoing.write(piece);
        }
        outgoing.end();
    });
    expect(seen).toEqual([]);
});
