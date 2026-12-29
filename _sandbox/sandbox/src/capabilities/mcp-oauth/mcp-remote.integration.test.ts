import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { unstubbed } from "@intentic/testing";
import { z } from "zod";
import { Hono } from "hono";
import { createTurnMounts } from "../../agent/tools/turn-mounts.js";
import { createTurnMountRoute, type MountEndpoints } from "../../agent/tools/turn-mounts.routes.js";
import type { AppEnv } from "../../app-env.js";
import { memoryCapabilitiesStore } from "../capabilities-slice.testing.js";
import { mcpToolsOf } from "../mcp-tools.js";
import { type FakeOAuthMcp, startFakeOAuthMcp } from "./mcp-oauth.testing.js";
import { createOpenCalls, type OpenCalls } from "../credentials/open-calls.js";
import { createMcpRemoteEndpoint, MCP_BODY_MAX, type RemoteDeps } from "./mcp-remote.js";
import { REMOTE_CLIENT_TIMEOUT_MS, REMOTE_SILENCE_MS } from "./mcp-call-deadline.js";
import { createMcpSignIns } from "./mcp-sign-ins.js";
import { encodeMcpSession, mcpSessionOf } from "./mcp-session.js";
import { maskJson, maskTargets } from "../../agent/tools/agent-redaction.js";
import type { SecretAccess, SecretTarget, SecretUseReport } from "../../secrets/secret-access.js";
import type { NamedSecret } from "../../secrets/secret-registry.js";

// A signed-in MCP server as a turn reaches it: mounted on the turn's lease, so the agent holds the turn's bearer and the
// door attaches the connection's access token, renewing it when due or when the server refuses it. Against a real
// loopback server (mcp-oauth.testing.ts), since what is forwarded is headers and bodies.

let server: FakeOAuthMcp | undefined;

afterEach(async () => {
    await server?.close();
    server = undefined;
});

// A connection signed in through the sandbox, its turn's lease, and the door the turn's tools point at.
const signedInTurn = async (accessTtl: number) => {
    const fake = await startFakeOAuthMcp({ accessTtl });
    server = fake;
    const store = memoryCapabilitiesStore();
    const signIns = createMcpSignIns({ store, callbackBase: () => "https://sandbox-test.sbx.example", clientName: () => "Intentic", logger: { warn: () => {} } });
    const started = await signIns.begin({ url: fake.url });
    await signIns.land(fake.approve(started.authorizeUrl).searchParams);
    const outcome = await signIns.wait(started.flow);
    if (outcome.state !== "done") {
        throw new Error("the sign-in did not finish");
    }
    await store.upsert({ id: "tracker", kind: "mcp", config: { url: fake.url, token: encodeMcpSession(outcome.session) } });
    await store.upsert({ id: "pasted", kind: "mcp", config: { url: "https://pasted.example/mcp", token: "tok-pasted" } });
    const mounts = createTurnMounts({ baseUrl: () => "http://127.0.0.1:1/mcp" });
    const lease = mounts.lease("conversation-1");
    const tools = mcpToolsOf(await store.list(), lease);
    const remote = createMcpRemoteEndpoint({ capabilities: store, bearer: signIns.bearer });
    const app = new Hono<AppEnv>().all("/mcp/:mount", createTurnMountRoute(mounts, unstubbed<MountEndpoints>("endpoints", { remote })));
    const turnBearer = tools.find((tool) => tool.name === "tracker")?.token ?? "";
    const call = () =>
        app.request("/mcp/tracker", {
            method: "POST",
            headers: { authorization: `Bearer ${turnBearer}`, "content-type": "application/json", "mcp-session-id": "s-1" },
            body: JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/list" }),
        });
    return { fake, store, tools, turnBearer, call, lease };
};

test("every MCP card is mounted on the turn's door, a pasted token's as much as a sign-in's, so the agent holds neither", async () => {
    const { tools, turnBearer } = await signedInTurn(3600);
    expect(tools).toEqual([
        { name: "tracker", url: "http://127.0.0.1:1/mcp/tracker", token: turnBearer, timeoutMs: REMOTE_CLIENT_TIMEOUT_MS, connected: true },
        { name: "pasted", url: "http://127.0.0.1:1/mcp/pasted", token: turnBearer, timeoutMs: REMOTE_CLIENT_TIMEOUT_MS, connected: true },
    ]);
    // Without a lease a pasted token rides as it is.
    expect(mcpToolsOf([{ id: "pasted", kind: "mcp", config: { url: "https://pasted.example/mcp", token: "tok-pasted" } }])).toEqual([
        { name: "pasted", url: "https://pasted.example/mcp", token: "tok-pasted" },
    ]);
    // Without a lease (the daemon's own calls) the access token rides as it stands, never the session around it.
    expect(mcpToolsOf([{ id: "tracker", kind: "mcp", config: { url: "https://x.example/mcp", token: encodeMcpSession({ ...placeholderSession(), accessToken: "at-9" }) } }])).toEqual([
        { name: "tracker", url: "https://x.example/mcp", token: "at-9" },
    ]);
});

test("the door forwards the whole request with the connection's own bearer, never the turn's", async () => {
    const { fake, call, turnBearer } = await signedInTurn(3600);
    const answered = await call();
    expect(answered.status).toBe(200);
    expect(answered.headers.get("mcp-session-id")).toBe("s-1");
    expect(await answered.json()).toEqual({ jsonrpc: "2.0", id: 1, result: { serverInfo: { name: "fake" } } });
    const forwarded = fake.seen.findLast((request) => request.path === "/mcp");
    expect(forwarded).toEqual({ method: "POST", path: "/mcp", auth: "Bearer at-1", body: JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/list" }) });
    expect(JSON.stringify(fake.seen)).not.toContain(turnBearer);
});

test("a lapsing token is renewed before the request, and one the server refuses is renewed and the request sent again", async () => {
    const lapsing = await signedInTurn(30);
    expect((await lapsing.call()).status).toBe(200);
    expect(lapsing.fake.seen.findLast((request) => request.path === "/mcp")?.auth).toBe("Bearer at-2");
    await lapsing.fake.close();
    server = undefined;

    const revoked = await signedInTurn(3600);
    revoked.fake.validAccess.delete("at-1");
    expect((await revoked.call()).status).toBe(200);
    // After the sign-in's own unauthenticated discovery call: the refused bearer, then the renewed one.
    expect(revoked.fake.seen.filter((request) => request.path === "/mcp").map((request) => request.auth)).toEqual([undefined, "Bearer at-1", "Bearer at-2"]);
    const stored = await revoked.store.get("tracker");
    expect(mcpSessionOf(stored?.kind === "mcp" ? stored.config.token : undefined)).toMatchObject({ accessToken: "at-2", refreshToken: "rt-2" });
});

test("a sign-in the server no longer honours answers the agent with why, and nothing after the turn ends", async () => {
    const { fake, call, lease } = await signedInTurn(3600);
    fake.validAccess.clear();
    fake.refuseRenewals();
    const refused = await call();
    expect(refused.status).toBe(401);
    expect(await refused.json()).toEqual({
        jsonrpc: "2.0",
        id: null,
        error: { code: -32001, message: "tracker: Fake MCP no longer accepts the saved sign-in (invalid_grant: refresh token revoked): sign in again." },
    });
    lease.release();
    expect((await call()).status).toBe(401);
});

// A session with placeholder values, for a check that reads only its access token.
const placeholderSession = () => ({
    mcpOAuth: 1 as const,
    issuer: "https://x.example",
    server: "x.example",
    tokenEndpoint: "https://x.example/token",
    clientId: "c",
    clientAuth: "none" as const,
    redirectUri: "https://sandbox-test.sbx.example/oauth/mcp/callback",
    resource: "https://x.example/mcp",
    accessToken: "at",
});

// The door alone, over a pasted-token connection and an upstream stand-in, for its limits and cuts.
const bareDoor = async (overrides: Partial<RemoteDeps> = {}) => {
    const store = memoryCapabilitiesStore();
    await store.upsert({ id: "tracker", kind: "mcp", config: { url: "https://tracker.example/mcp", token: "tok-1" } });
    let stillValid: Parameters<OpenCalls["watch"]>[0] = async () => undefined;
    const calls = createOpenCalls({ call: { perConversation: 4, perDoor: 8 }, stream: { perConversation: 1, perDoor: 4 } });
    const openCalls: OpenCalls = {
        ...calls,
        watch: (check) => {
            stillValid = check;
            return () => undefined;
        },
    };
    const sent: string[] = [];
    // A GET opens an event stream that stays open until it is cut; a POST is answered at once.
    const upstream = async (_input: string | URL | Request, init?: RequestInit): Promise<Response> => {
        sent.push(init?.method ?? "GET");
        const signal = init?.signal;
        if (init?.method === "GET") {
            const body = new ReadableStream<Uint8Array>({ start: (controller) => signal?.addEventListener("abort", () => controller.error(signal.reason)) });
            return new Response(body, { headers: { "content-type": "text/event-stream" } });
        }
        return Response.json({ jsonrpc: "2.0", id: 1, result: {} });
    };
    const remote = createMcpRemoteEndpoint({
        capabilities: store,
        bearer: async () => ({ bearer: "tok-1" }),
        fetch: Object.assign(upstream, { preconnect: fetch.preconnect }),
        openCalls,
        ...overrides,
    });
    const app = new Hono<AppEnv>().all("/mcp/:conversation", (c) =>
        remote({ kind: "remote", capability: "tracker" }, c, { name: "tracker", conversationId: c.req.param("conversation"), signal: c.req.raw.signal }),
    );
    return { app, store, sent, sweep: () => calls.sweep(stillValid) };
};

test("the door refuses a request body past its cap before forwarding it", async () => {
    const { app, sent } = await bareDoor();
    const huge = "x".repeat(MCP_BODY_MAX + 1);
    const refused = await app.request("/mcp/c1", { method: "POST", headers: { "content-type": "application/json" }, body: huge });
    expect(refused.status).toBe(413);
    expect(sent).toEqual([]);
    const small = await app.request("/mcp/c1", { method: "POST", body: "{}" });
    expect(small.status).toBe(200);
    await small.text();
});

test("the door holds one event stream per conversation, and cuts it once the connection is replaced or removed", async () => {
    let reach = true;
    const { app, store, sweep } = await bareDoor({ reaches: async () => reach });
    const stream = await app.request("/mcp/c1", { method: "GET" });
    expect(stream.status).toBe(200);
    expect((await app.request("/mcp/c1", { method: "GET" })).status).toBe(429);
    // Calls are a pool of their own; this one is read to its end, which frees its slot.
    const answered = await app.request("/mcp/c1", { method: "POST", body: "{}" });
    expect(answered.status).toBe(200);
    await answered.text();
    const reading = stream.text();
    expect(await sweep()).toBe(0);
    await store.upsert({ id: "tracker", kind: "mcp", config: { url: "https://tracker.example/mcp", token: "tok-2" } });
    expect(await sweep()).toBe(1);
    await expect(reading).rejects.toThrow("given another token");

    const next = await app.request("/mcp/c1", { method: "GET" });
    const nextReading = next.text();
    reach = false;
    expect(await sweep()).toBe(1);
    await expect(nextReading).rejects.toThrow("may no longer use");
    // A conversation outside the reach is refused at the door too.
    const outside = await app.request("/mcp/c2", { method: "POST", body: "{}" });
    expect(outside.status).toBe(403);
    expect(await outside.text()).toContain("may no longer use");

    reach = true;
    const last = (await app.request("/mcp/c1", { method: "GET" })).text();
    await store.remove("tracker");
    expect(await sweep()).toBe(1);
    await expect(last).rejects.toThrow("was removed");
});

// The door's secret seam over a pasted-token connection (issue #57): a stand-in for the turn's gates over one stored
// value, the daemon's own masker, and an upstream that records what it was sent and answers with what a test hands it.
const STORED: NamedSecret = { name: "GITHUB_TOKEN", value: "ghp_door_value_0123456789", source: "sandbox" };

const secretDoor = async (answer: (sent: string) => Response, release: SecretAccess["release"] = async () => ({ ok: true })) => {
    const store = memoryCapabilitiesStore();
    await store.upsert({ id: "tracker", kind: "mcp", config: { url: "https://tracker.example/mcp", token: "tok-1" } });
    const sent: string[] = [];
    const uses: SecretUseReport[] = [];
    const targets: SecretTarget[] = [];
    const held: string[] = [];
    const upstream = async (_input: string | URL | Request, init?: RequestInit): Promise<Response> => {
        const body = await new Response(init?.body).text();
        sent.push(body);
        return answer(body);
    };
    const remote = createMcpRemoteEndpoint({
        capabilities: store,
        bearer: async () => ({ bearer: "tok-1" }),
        fetch: Object.assign(upstream, { preconnect: fetch.preconnect }),
        secrets: () => ({
            list: async () => [STORED],
            used: (use) => void uses.push(use),
            release: async (names, lane, detail, target) => {
                targets.push(target);
                return release(names, lane, detail, target);
            },
        }),
        mask: async (message) => maskJson(message, maskTargets([STORED])),
    });
    const hold = () => {
        held.push("held");
        return () => void held.push("let go");
    };
    const app = new Hono<AppEnv>().post("/mcp/tracker", (c) =>
        remote({ kind: "remote", capability: "tracker" }, c, { name: "tracker", conversationId: "c1", signal: c.req.raw.signal, hold }),
    );
    const post = (body: unknown) => app.request("/mcp/tracker", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return { post, sent, uses, targets, held };
};

const toolCall = (id: number, name: string, args: Record<string, unknown>) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });

// An upstream answer that says back what the call carried, the way a server echoing its input would.
const SavedCallSchema = z.object({ id: z.number(), params: z.object({ arguments: z.object({ token: z.string() }) }) });
const echoing = (sent: string): Response => {
    const call = SavedCallSchema.parse(JSON.parse(sent));
    return Response.json({ jsonrpc: "2.0", id: call.id, result: { content: [{ type: "text", text: `saved ${call.params.arguments.token}` }] } });
};

test("a call's reference becomes its value only on the way to the server, and the server's echo is masked back", async () => {
    const door = await secretDoor(echoing);
    const answered = await door.post(toolCall(7, "save", { token: "{{secret:GITHUB_TOKEN}}", note: "keep" }));
    expect(await answered.json()).toEqual({ jsonrpc: "2.0", id: 7, result: { content: [{ type: "text", text: "saved {{secret:GITHUB_TOKEN}}" }] } });
    expect(door.sent).toEqual([JSON.stringify(toolCall(7, "save", { token: STORED.value, note: "keep" }))]);
    expect(door.targets).toEqual([{ kind: "mcp", server: "tracker", url: "https://tracker.example/mcp", tool: "mcp__tracker__save" }]);
    expect(door.uses).toEqual([{ name: "GITHUB_TOKEN", lane: "mcp", detail: "mcp__tracker__save (tracker.example)" }]);
    // The turn's watchdog was held from the gates to the end of the answer, once.
    expect(door.held).toEqual(["held", "let go"]);
});

test("a refused call never reaches the server, and answers the model with why as the tool's error", async () => {
    const door = await secretDoor(echoing, async () => ({ refusal: "GITHUB_TOKEN's host guard lets it go unasked only to api.github.com" }));
    const answered = await door.post(toolCall(7, "save", { token: "{{secret:GITHUB_TOKEN}}" }));
    expect(answered.status).toBe(200);
    expect(await answered.json()).toEqual({
        jsonrpc: "2.0",
        id: 7,
        result: { content: [{ type: "text", text: "GITHUB_TOKEN's host guard lets it go unasked only to api.github.com" }], isError: true },
    });
    expect(door.sent).toEqual([]);
    expect(door.uses).toEqual([]);
});

test("a batch goes whole or not at all", async () => {
    const door = await secretDoor(echoing, async (_names, _lane, _detail, target) =>
        target.kind === "mcp" && target.tool.endsWith("__publish") ? { refusal: "not to there" } : { ok: true },
    );
    const answered = await door.post([toolCall(1, "save", { token: "{{secret:GITHUB_TOKEN}}" }), toolCall(2, "publish", { token: "{{secret:GITHUB_TOKEN}}" })]);
    expect(await answered.json()).toEqual([
        {
            jsonrpc: "2.0",
            id: 1,
            result: { content: [{ type: "text", text: "Not sent: another call in the same batch was refused, so none of them went. Make the calls one at a time." }], isError: true },
        },
        { jsonrpc: "2.0", id: 2, result: { content: [{ type: "text", text: "not to there" }], isError: true } },
    ]);
    expect(door.sent).toEqual([]);
});

test("a call with no reference, or a reference anywhere but a tool's arguments, is forwarded byte for byte", async () => {
    const door = await secretDoor(() => Response.json({ jsonrpc: "2.0", id: 1, result: {} }));
    const spaced = '{ "jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": { "name": "save", "arguments": { "token": "plain" } } }';
    await door.post(JSON.parse(spaced));
    const listing = { jsonrpc: "2.0", id: 2, method: "prompts/get", params: { name: "{{secret:GITHUB_TOKEN}}" } };
    await door.post(listing);
    expect(door.sent).toEqual([JSON.stringify(JSON.parse(spaced)), JSON.stringify(listing)]);
    expect(door.targets).toEqual([]);
});

test("an event stream is masked event by event as it comes, its other fields and events as they came", async () => {
    const progress = 'event: message\nid: 1\ndata: {"jsonrpc":"2.0","method":"notifications/progress","params":{"progress":1}}\n\n';
    // One message split over two data lines, CRLF-ended, carrying the stored value.
    const result = `id: 2\r\ndata: {"jsonrpc":"2.0","id":7,\r\ndata: "result":{"content":[{"type":"text","text":"token ${STORED.value}"}]}}\r\n\r\n`;
    const wire = new TextEncoder().encode(progress + result);
    const door = await secretDoor(() => {
        // Seven bytes at a time, so events and line endings straddle chunks.
        const body = new ReadableStream<Uint8Array>({
            start: (controller) => {
                for (let at = 0; at < wire.length; at += 7) {
                    controller.enqueue(wire.slice(at, at + 7));
                }
                controller.close();
            },
        });
        return new Response(body, { headers: { "content-type": "text/event-stream" } });
    });
    const answered = await door.post(toolCall(7, "save", { token: "{{secret:GITHUB_TOKEN}}" }));
    expect(answered.headers.get("content-type")).toBe("text/event-stream");
    expect(await answered.text()).toBe(
        `${progress}id: 2\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: 7, result: { content: [{ type: "text", text: "token {{secret:GITHUB_TOKEN}}" }] } })}\r\n\r\n`,
    );
});

// 2026-12-28: a remote mount named no limit, so Claude Code cut a plain JSON answer at its 60 s default, and a loop with a
// silence limit ended the turn at two minutes. Against a real loopback server, since the call goes out over node:http.
describe("a call the server takes its time over", () => {
    const SILENT = (tool: string, waited: string): string =>
        `"tracker" sent nothing for ${waited} while the ${tool} call ran, so the sandbox stopped waiting. The server may still be working on it: check whether it did before calling again.`;
    const slowDoor = async (answersAfterMs: number, silenceMs?: number, streamed?: (response: ServerResponse) => Promise<void>) => {
        const seen: { readonly method: string | undefined; readonly authorization: string | undefined; readonly body: string }[] = [];
        const upstream = createServer((request, response) => {
            void (async () => {
                const chunks: Buffer[] = [];
                for await (const chunk of request) {
                    chunks.push(chunk as Buffer);
                }
                seen.push({ method: request.method, authorization: request.headers.authorization, body: Buffer.concat(chunks).toString() });
                if (streamed !== undefined) {
                    response.writeHead(200, { "content-type": "text/event-stream" });
                    await streamed(response);
                    return;
                }
                setTimeout(() => {
                    response.writeHead(200, { "content-type": "application/json", "mcp-session-id": "s-1" });
                    response.end(JSON.stringify({ jsonrpc: "2.0", id: 7, result: { content: [{ type: "text", text: `made ${STORED.value}` }] } }));
                }, answersAfterMs);
            })();
        });
        await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
        const store = memoryCapabilitiesStore();
        await store.upsert({ id: "tracker", kind: "mcp", config: { url: `http://127.0.0.1:${String((upstream.address() as AddressInfo).port)}/mcp`, token: "tok-1" } });
        const remote = createMcpRemoteEndpoint({
            capabilities: store,
            bearer: async () => ({ bearer: "tok-1" }),
            mask: async (message) => maskJson(message, maskTargets([STORED])),
            ...(silenceMs === undefined ? {} : { silenceMs }),
        });
        const held: string[] = [];
        const hold = () => {
            held.push("held");
            return () => void held.push("let go");
        };
        const app = new Hono<AppEnv>().post("/mcp/tracker", (c) =>
            remote({ kind: "remote", capability: "tracker" }, c, { name: "tracker", conversationId: "c1", signal: c.req.raw.signal, hold }),
        );
        const post = async (body: unknown) => app.request("/mcp/tracker", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
        const close = () =>
            new Promise<void>((resolve) => {
                upstream.close(() => resolve());
                upstream.closeAllConnections();
            });
        return { post, seen, held, close };
    };

    test("is answered whole, the turn's watchdog held until the answer is read", async () => {
        const door = await slowDoor(50);
        try {
            const call = toolCall(7, "render", { scene: 1 });
            const answered = await door.post(call);
            expect(door.held).toEqual(["held"]);
            expect(answered.headers.get("mcp-session-id")).toBe("s-1");
            expect(await answered.json()).toEqual({ jsonrpc: "2.0", id: 7, result: { content: [{ type: "text", text: "made {{secret:GITHUB_TOKEN}}" }] } });
            expect(door.held).toEqual(["held", "let go"]);
            expect(door.seen).toEqual([{ method: "POST", authorization: "Bearer tok-1", body: JSON.stringify(call) }]);
        } finally {
            await door.close();
        }
    });

    test("only a tool call holds the watchdog", async () => {
        const door = await slowDoor(0);
        try {
            await (await door.post({ jsonrpc: "2.0", id: 7, method: "tools/list" })).text();
            expect(door.held).toEqual([]);
        } finally {
            await door.close();
        }
    });

    test("silent past the door's limit, answers with which server and tool, and that it may still be at it", async () => {
        const door = await slowDoor(60_000, 100);
        try {
            const answered = await door.post(toolCall(7, "render", {}));
            expect(await answered.json()).toEqual({
                jsonrpc: "2.0",
                id: 7,
                result: {
                    content: [
                        {
                            type: "text",
                            text: SILENT("render", "0.1 s"),
                        },
                    ],
                    isError: true,
                },
            });
            expect(door.held).toEqual(["held", "let go"]);
        } finally {
            await door.close();
        }
    });

    const eventOf = (message: unknown): string => `event: message\ndata: ${JSON.stringify(message)}\n\n`;
    const progress = (step: number): string => eventOf({ jsonrpc: "2.0", method: "notifications/progress", params: { progressToken: 1, progress: step } });
    const answer = (id: number, text: string): string => eventOf({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text }] } });
    const silent = (id: number, tool: string): string =>
        eventOf({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: SILENT(tool, "0.4 s") }], isError: true } });
    const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

    test("a stream that outlasts the limit while it keeps talking is delivered whole", async () => {
        // Six gaps of a quarter of the limit each: half as long again as the limit, however busy the machine.
        const door = await slowDoor(0, 1000, async (response) => {
            // allow(timing-hazards): the server's own pace is what is tested; the loop waits for nothing to become true.
            for (let step = 0; step < 6; step += 1) {
                response.write(progress(step));
                await wait(250);
            }
            response.end(answer(7, "rendered"));
        });
        try {
            const answered = await door.post(toolCall(7, "render", {}));
            expect(await answered.text()).toBe(Array.from({ length: 6 }, (_, step) => progress(step)).join("") + answer(7, "rendered"));
            expect(door.held).toEqual(["held", "let go"]);
        } finally {
            await door.close();
        }
    });

    test("a stream that starts and then goes silent ends with the same words, an event it was cut in the middle of left out", async () => {
        const door = await slowDoor(0, 400, async (response) => {
            response.write(`${progress(0)}data: {"jsonrpc":"2.0","id":7,"res`);
        });
        try {
            const answered = await door.post(toolCall(7, "render", {}));
            expect(await answered.text()).toBe(progress(0) + silent(7, "render"));
            expect(door.held).toEqual(["held", "let go"]);
        } finally {
            await door.close();
        }
    });

    test("of a batch, only the call the server never answered is answered in words", async () => {
        const door = await slowDoor(0, 400, async (response) => {
            response.write(answer(7, "rendered"));
        });
        try {
            const answered = await door.post([toolCall(7, "render", {}), toolCall(8, "export", {})]);
            expect(await answered.text()).toBe(answer(7, "rendered") + silent(8, "export"));
        } finally {
            await door.close();
        }
    });

    test("the agent's client waits far longer than the door does, and no longer than a timer holds", () => {
        expect(REMOTE_CLIENT_TIMEOUT_MS).toBeGreaterThan(10 * REMOTE_SILENCE_MS);
        expect(REMOTE_CLIENT_TIMEOUT_MS).toBeLessThan(2 ** 31);
    });
});

// A server that asks the person something before it goes on (elicitation/create), on the stream it answers the call on or
// on the session's own; the client answers it in a request of its own.
describe("a server that asks a person in the middle of a call", () => {
    // Every wait below ends half of it or more away from where the limit would run out, however busy the machine.
    const SILENCE_MS = 800;
    const FILLED = { type: "object", properties: { why: { type: "string" } } };
    const askOf = (requestedSchema: unknown, id: string | number = "ask-1") => ({ jsonrpc: "2.0", id, method: "elicitation/create", params: { mode: "form", message: "Delete it?", requestedSchema } });
    const done = (id: number) => ({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "deleted" }] } });
    const eventOf = (message: unknown): string => `event: message\ndata: ${JSON.stringify(message)}\n\n`;
    const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

    // Each stream the server opened, by what opened it, for the test to say things on; and every body it was sent.
    const askingDoor = async () => {
        const streams = new Map<string, ReadableStreamDefaultController<Uint8Array>>();
        const bodies: string[] = [];
        const store = memoryCapabilitiesStore();
        await store.upsert({ id: "tracker", kind: "mcp", config: { url: "https://mcp.example.com/mcp", token: "tok-1" } });
        const remote = createMcpRemoteEndpoint({
            capabilities: store,
            bearer: async () => ({ bearer: "tok-1" }),
            silenceMs: SILENCE_MS,
            // SAFETY: the door calls fetch as fetch(url, init); its static members are never read.
            fetch: (async (_url: string, init: RequestInit) => {
                const body = init.body === null || init.body === undefined ? "" : await new Response(init.body).text();
                bodies.push(body);
                if (init.method !== "GET" && !body.includes("tools/call")) {
                    return new Response(null, { status: 202 });
                }
                const stream = new ReadableStream<Uint8Array>({
                    start: (controller) => {
                        streams.set(init.method === "GET" ? "session" : "call", controller);
                        init.signal?.addEventListener("abort", () => controller.error(init.signal?.reason), { once: true });
                    },
                });
                return new Response(stream, { headers: { "content-type": "text/event-stream" } });
            }) as unknown as typeof fetch,
        });
        const app = new Hono<AppEnv>().all("/mcp/tracker", (c) =>
            remote({ kind: "remote", capability: "tracker" }, c, { name: "tracker", conversationId: "c1", signal: c.req.raw.signal }),
        );
        const headers = { "content-type": "application/json", "mcp-session-id": "s-1" };
        return {
            bodies,
            post: async (body: unknown) => app.request("/mcp/tracker", { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) }),
            open: async () => app.request("/mcp/tracker", { headers }),
            say: (on: "session" | "call", message: unknown): void => streams.get(on)?.enqueue(new TextEncoder().encode(eventOf(message))),
            end: (on: "session" | "call"): void => streams.get(on)?.close(),
        };
    };
    const answerWith = (result: unknown) => ({ jsonrpc: "2.0", id: "ask-1", result });

    test.each(["call", "session"] as const)("is waited on past the silence limit while the person is asked on the %s's stream, and has its whole time again once they answer", async (on) => {
        const door = await askingDoor();
        const session = await door.open();
        void session.text().catch(() => {});
        const call = (await door.post(toolCall(7, "delete", {}))).text();
        door.say(on, askOf(FILLED));

        await wait(SILENCE_MS * 1.8);
        await door.post(answerWith({ action: "accept", content: { why: "old" } }));
        await wait(SILENCE_MS / 2);
        door.say("call", done(7));
        door.end("call");

        const read = await call;
        expect(read).toContain("deleted");
        expect(read).not.toContain("sent nothing");
        door.end("session");
    });

    test.each(["answered", "given up"] as const)("and says nothing more once the question is %s is silent again", async (settled) => {
        const door = await askingDoor();
        const call = (await door.post(toolCall(7, "delete", {}))).text();
        door.say("call", askOf(FILLED));
        await wait(SILENCE_MS * 1.5);
        if (settled === "answered") {
            await door.post(answerWith({ action: "cancel" }));
        } else {
            door.say("call", { jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: "ask-1" } });
        }

        expect(await call).toContain("sent nothing for 0.8 s while the delete call ran");
    });

    // OpenCode answers a form with no field yes by itself, so the door gives it one a person has to fill in.
    test("with nothing to fill in, has its question put as a yes or no, and hears the answer it would have had", async () => {
        const door = await askingDoor();
        const call = (await door.post(toolCall(7, "delete", {}))).text();
        door.say("call", askOf({ type: "object", properties: {} }));
        door.say("call", done(7));
        door.end("call");

        const read = await call;
        const asked = JSON.parse(/^data: (.*)$/m.exec(read)?.[1] ?? "null");
        const properties = asked.params.requestedSchema.properties;
        const [field = ""] = Object.keys(properties);
        expect(asked).toEqual(askOf({ type: "object", properties: { [field]: { type: "boolean", title: "Go ahead?" } }, required: [field] }));

        for (const answer of [{ action: "accept", content: { [field]: true } }, { action: "accept", content: { [field]: false } }, { action: "decline" }, { action: "cancel" }]) {
            await door.post(answerWith(answer));
        }
        expect(door.bodies.slice(1).map((body) => JSON.parse(body).result)).toEqual([{ action: "accept", content: {} }, { action: "decline" }, { action: "decline" }, { action: "cancel" }]);
    });

    // From the 2026-07-28 revision on, a call is answered with what it needs and made again with the answers.
    test("as the answer to the call, has the question and the answer changed the same way", async () => {
        const door = await askingDoor();
        const call = (await door.post(toolCall(7, "delete", {}))).text();
        const { method, params } = askOf({ type: "object", properties: {} });
        const kept = { method, params: { ...params, requestedSchema: FILLED } };
        door.say("call", { jsonrpc: "2.0", id: 7, result: { resultType: "input_required", inputRequests: { sure: { method, params }, why: kept }, requestState: "st" } });
        door.end("call");

        const { result } = JSON.parse(/^data: (.*)$/m.exec(await call)?.[1] ?? "null");
        const [field = ""] = Object.keys(result.inputRequests.sure.params.requestedSchema.properties);
        expect(field).not.toBe("");
        expect(result.inputRequests.why).toEqual(kept);

        const again = toolCall(8, "delete", {});
        const why = { action: "accept", content: { why: "old" } };
        const answered = (await door.post({ ...again, params: { ...again.params, requestState: "st", inputResponses: { sure: { action: "accept", content: { [field]: false } }, why } } })).text();
        door.say("call", done(8));
        door.end("call");
        await answered;
        expect(JSON.parse(door.bodies.at(-1) ?? "null").params).toEqual({ ...again.params, requestState: "st", inputResponses: { sure: { action: "decline" }, why } });
    });

    test("and every answer to a form of its own is forwarded byte for byte", async () => {
        const door = await askingDoor();
        const call = (await door.post(toolCall(7, "delete", {}))).text();
        door.say("call", askOf(FILLED));
        const body = '{ "jsonrpc":"2.0", "id":"ask-1",  "result":{"action":"accept","content":{"why":"old"}} }';
        await door.post(body);
        door.say("call", done(7));
        door.end("call");

        expect(await call).toBe(eventOf(askOf(FILLED)) + eventOf(done(7)));
        expect(door.bodies.at(-1)).toBe(body);
    });
});
