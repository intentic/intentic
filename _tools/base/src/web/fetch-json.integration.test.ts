import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { FetchJsonError, type FetchJsonInit, fetchJson, fetchJsonResponse } from "./fetch-json.js";

// A real loopback server: a deadline and a refused connection are transport facts no stubbed fetch reproduces.

let server: Server;
let base: string;

beforeAll(async () => {
    server = createServer((request, response) => {
        if (request.url === "/echo") {
            let body = "";
            request.on("data", (chunk: Buffer) => (body += chunk.toString()));
            request.on("end", () => response.end(JSON.stringify({ method: request.method, type: request.headers["content-type"], body })));
        } else if (request.url === "/empty") {
            response.statusCode = 204;
            response.end();
        } else if (request.url === "/not-json") {
            response.end("plain words");
        }
        // "/stall" never answers.
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    // SAFETY: a server listening on a TCP port reports an AddressInfo.
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => {
    server.closeAllConnections();
    server.close();
});

test("sends a json body with its content type and answers the parsed body, undefined for an empty one", async () => {
    expect(await fetchJson(`${base}/echo`, { method: "POST", json: { a: 1 } })).toEqual({ method: "POST", type: "application/json", body: `{"a":1}` });
    expect(await fetchJsonResponse(`${base}/empty`)).toMatchObject({ status: 204, json: undefined });
});

// Its own deadline, the caller's abort and the network are told apart: a caller retries one, reports another, drops the third.
test.each<[kind: string, path: string, init: () => FetchJsonInit]>([
    ["parse", "/not-json", () => ({})],
    ["timeout", "/stall", () => ({ timeoutMs: 100 })],
    ["aborted", "/stall", () => ({ signal: AbortSignal.timeout(50), timeoutMs: 10_000 })],
    // Port 1 on loopback: nothing listens, so the connection is refused at once.
    ["transport", "http://127.0.0.1:1/x", () => ({})],
])("a %s failure is named as one", async (kind, path, init) => {
    const thrown: unknown = await fetchJson(new URL(path, base), init()).catch((error: unknown) => error);
    expect(thrown).toBeInstanceOf(FetchJsonError);
    expect(thrown).toMatchObject({ kind });
});
