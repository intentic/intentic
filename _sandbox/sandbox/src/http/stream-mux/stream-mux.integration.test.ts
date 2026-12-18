import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { sandboxContract } from "@intentic/sandbox-contract";
import { STREAM_MUX_PATH } from "@intentic/sandbox-contract/protocol/stream-mux";
import { createORPCClient } from "@orpc/client";
import type { ContractRouterClient } from "@orpc/contract";
import { OpenAPILink } from "@orpc/openapi-client/fetch";
import { createApp } from "../../app.js";
import { testConfig } from "../../env.config.testing.js";
import { rejectAuth } from "../../auth/auth-slice.testing.js";
import { collect, proven, rejectForbidden } from "../../harness/route-client.testing.js";
import { services } from "../../harness/route-services.testing.js";
import { attachedRows, startedRun } from "../../harness/route-turns.testing.js";
import { muxHarness } from "./stream-mux.testing.js";

// A socket of channels against the whole app (createApp, every middleware), held to what the same calls answer over HTTP.

type App = ReturnType<typeof createApp>;

// The same typed client the browser uses, over HTTP to the in-process app or over a channel of a socket to it.
const clientOver = (fetch: (request: Request) => Promise<Response>): ContractRouterClient<typeof sandboxContract> =>
    createORPCClient(new OpenAPILink(sandboxContract, { url: "http://sandbox-test.local", fetch: async (request) => fetch(request) }));

const overHttp = (app: App) => async (request: Request) => app.request(request);
const overMux = (app: App) => muxHarness(async (request) => app.fetch(request)).fetch;

// Status and body of one call each way, for the two to be compared whole.
const both = async (app: App, path: string, init: RequestInit = {}) => {
    const http = await app.request(new Request(`http://sandbox-test.local${path}`, init));
    const carried = await overMux(app)(new Request(`http://sandbox-test.local${path}`, init));
    return {
        http: { status: http.status, body: await http.text() },
        mux: { status: carried.status, body: await carried.text() },
    };
};

test("a call with no session is refused on a channel exactly as over HTTP", async () => {
    const app = createApp(services({ auth: { authorize: rejectAuth, authorizeOwner: rejectAuth } }));
    const { http, mux } = await both(app, "/system/metrics", { headers: { authorization: "Bearer stale" } });
    expect(http.status).toBe(401);
    expect(mux).toEqual(http);
});

test("a signed-in stranger is refused on a channel exactly as over HTTP", async () => {
    const app = createApp(services({ auth: { authorize: rejectForbidden, authorizeOwner: rejectForbidden } }));
    const { http, mux } = await both(app, "/events", { headers: { authorization: "Bearer someone" } });
    expect(http.status).toBe(403);
    expect(mux).toEqual(http);
});

test("a member below a route's floor is refused on a channel exactly as over HTTP", async () => {
    const app = createApp(services({ auth: { authorize: async () => proven("v@x.com", "viewer"), authorizeOwner: rejectForbidden } }));
    const init = { method: "POST", headers: { authorization: "Bearer v", "content-type": "application/json" }, body: JSON.stringify({ prompt: "hi" }) };
    const { http, mux } = await both(app, "/agent", init);
    expect(http.status).toBe(403);
    expect(mux).toEqual(http);
});

test("/events over a channel opens with the same hello as over HTTP", async () => {
    const app = createApp(services({ auth: { authorize: async () => proven("o@x.com", "owner"), authorizeOwner: async () => {} } }));
    const helloOver = async (fetch: (request: Request) => Promise<Response>) => {
        const stop = new AbortController();
        const frames = (await clientOver(fetch).system.events({ clientId: "mux-1" }, { signal: stop.signal }))[Symbol.asyncIterator]();
        const { value, done } = await frames.next();
        stop.abort();
        if (done === true) {
            throw new Error("the stream ended before its first frame");
        }
        return value;
    };
    const http = await helloOver(overHttp(app));
    const mux = await helloOver(overMux(app));
    expect(mux.kind).toBe("hello");
    // The fake files seam forgets the id it minted, so each connection names a fresh one; everything else is the same.
    expect({ ...mux, workspaceId: "" }).toEqual({ ...http, workspaceId: "" });
});

test("/agent/attach over a channel replays the run whole, every time it is attached, as over HTTP", async () => {
    const app = createApp(
        services({
            async *agent() {
                yield { kind: "delta", text: "hello from the run" };
                yield { kind: "done" };
            },
        }),
    );
    const http = clientOver(overHttp(app));
    const run = await startedRun(http, { prompt: "say hello", conversationId: "conv-mux", isolated: true });
    const overHttpFrames = await collect(await http.agent.attach({ conversationId: "conv-mux" }));
    // Attached twice over the socket, as a window that dropped and came back: each head carries the run's rows whole.
    for (const _ of [1, 2]) {
        const frames = await collect(await clientOver(overMux(app)).agent.attach({ conversationId: "conv-mux", run }));
        expect(frames[0]).toMatchObject({ kind: "attached", run });
        expect(frames.at(-1)).toEqual({ kind: "end" });
        expect(attachedRows(frames)).toEqual(attachedRows(overHttpFrames));
    }
});

test("the socket's own door refuses a page of a foreign origin, and anything that is not an upgrade", async () => {
    const app = createApp(services());
    const foreign = await app.request(STREAM_MUX_PATH, { headers: { origin: "https://elsewhere.example", upgrade: "websocket", connection: "Upgrade" } });
    expect(foreign.status).toBe(403);
    expect((await app.request(STREAM_MUX_PATH)).status).toBe(426);
});

// The editor's own copy (system/editor-copy/editor-copy.ts) is a page of the sandbox's own address, which is not the app's.
test("the socket's own door lets in the editor's copy served from this sandbox's own address", async () => {
    const own = "https://sandbox-82789f4106b4.sbx.intentic.dev";
    const app = createApp(services({ config: { ...testConfig, sandbox: { ...testConfig.sandbox, publicUrl: own } } }));
    const fromCopy = await app.request(STREAM_MUX_PATH, { headers: { origin: own, upgrade: "websocket", connection: "Upgrade" } });
    expect(fromCopy.status).not.toBe(403);
});

// Over a real socket, on the server the daemon is served by, under Node (Bun's own `ws` stands in for the real one):
// netd's word on the upgrade reaches each call, the call's own bearer rides its channel, a door is sent back to HTTP,
// and a page of another origin never gets a socket.
test("a browser's socket, through the daemon's own server: channels answered, a door sent back, a foreign page refused", () => {
    const probe = fileURLToPath(new URL("../__fixtures__/stream-mux-probe.testing.ts", import.meta.url));
    // SAFETY: the probe prints exactly one JSON object of this shape and nothing else.
    const probed = JSON.parse(execFileSync("node", ["--conditions=@intentic/src", "--import", "tsx", probe], { encoding: "utf8", timeout: 60_000 })) as {
        readonly refused: string;
        readonly answers: Record<string, unknown>;
    };
    expect(probed.refused).toBe("HTTP 403");
    expect(probed.answers).toEqual({
        "1": { status: 200, body: JSON.stringify({ listener: "loopback", auth: "Bearer b" }), ended: true },
        "2": { status: 421, refused: "refused", body: JSON.stringify({ error: "a door, a transfer or netd's own route goes over HTTP" }), ended: true },
    });
});
