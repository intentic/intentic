import { join } from "node:path";
import { HISTORY_ROOT } from "@intentic/constants";
import { unstubbed } from "@intentic/testing";
import { Hono } from "hono";
import { z } from "zod";
import { createTurnMounts, type RpcMessage } from "../agent/tools/turn-mounts.js";
import { createTurnMountRoute, type MountEndpoints } from "../agent/tools/turn-mounts.routes.js";
import type { Services } from "../composition.js";
import type { PeerDoor } from "./peer.js";
import type { PeerHub } from "./peer-hub.js";
import { admitPeer, createPeerRoutes, createRefusalLog, greetPeer, type PeerCallRoute } from "./peer-routes.js";
import { type Presented, webextEnrollmentsDocument, webextPairConsumedDocument } from "./enrollment.js";
import type { PeerStore } from "./peer-store.js";
import { ManifestUnreadableError } from "../store/json-file.js";

// A door's two documents on /history: a browser's, whose records carry nothing beside the digest.
const BROWSER_DOCUMENTS = { enrollments: webextEnrollmentsDocument, consumed: webextPairConsumedDocument };

// A peer's MCP bridge, reached the way a turn reaches it: mounted on a turn's lease and served by the daemon's one MCP
// door on a bare Hono. Pins the bridge's decisions (what an unknown or offline peer looks like, verbatim forwarding)
// plus its two hooks (judgement before a call, seal on the answer).

const door: PeerDoor<{ type: "hello"; token: string; version: string }, { version: string }, Record<never, never>> = {
    slug: "hosts",
    noun: "device",
    store: { documents: BROWSER_DOCUMENTS, key: "browsers", prefix: "iht_", extra: {} },
    hub: { domain: "hosts", heartbeatMs: 30_000, callTimeoutMs: 60_000, offline: (id) => `"${id}" is not connected right now` },
    hello: {
        schema: z.object({ type: z.literal("hello"), token: z.string(), version: z.string() }),
        announced: (hello) => ({ version: hello.version }),
    },
    scopesKind: "device",
    mcp: { serverName: (id) => `intentic-machine:${id}` },
    expired: "pairing expired",
};

type Hub = PeerHub<never, { version: string }, unknown, unknown>;

const routeFor = (
    overrides: {
        mcp?: (id: string, payload: unknown) => Promise<unknown>;
        enrolled?: boolean;
        online?: boolean;
        knownTools?: unknown;
        beforeCall?: (
            payload: unknown,
            call: { readonly id: string; readonly conversationId: string | undefined },
        ) => Promise<{ refusal: string } | undefined>;
        sealAnswer?: (id: string, tool: string, answer: unknown) => unknown;
        wake?: { send: (id: string) => Promise<boolean>; waitMs: number };
        whenOnline?: (id: string, timeoutMs: number) => Promise<boolean>;
        route?: (id: string, message: RpcMessage) => Promise<PeerCallRoute | undefined>;
    } = {},
) => {
    const remembered: unknown[] = [];
    const hub = {
        mcp: overrides.mcp ?? (async () => ({ jsonrpc: "2.0", id: 1, result: { ok: true } })),
        online: () => overrides.online ?? true,
        state: () => ({ online: overrides.online ?? true, announced: { version: "0.1.0" } }),
        knownTools: () => overrides.knownTools,
        rememberTools: (_id: string, result: unknown) => void remembered.push(result),
        whenOnline: overrides.whenOnline ?? (async () => false),
    } as unknown as Hub;
    const store = { enrolled: async () => overrides.enrolled ?? true } as unknown as PeerStore<Record<never, never>>;
    const routes = createPeerRoutes({ logger: { warn: () => {}, info: () => {} } } as unknown as Services, door, {
        store,
        hub,
        ...(overrides.beforeCall === undefined ? {} : { beforeCall: overrides.beforeCall }),
        ...(overrides.sealAnswer === undefined ? {} : { sealAnswer: overrides.sealAnswer }),
        ...(overrides.wake === undefined ? {} : { wake: overrides.wake }),
        ...(overrides.route === undefined ? {} : { route: overrides.route }),
    });
    const mounts = createTurnMounts({ baseUrl: () => "http://127.0.0.1:1/mcp" });
    const { token } = mounts.lease("conv-1").open({ name: "laptop", target: { kind: "device", id: "laptop" } });
    const app = new Hono().all("/mcp/:mount", createTurnMountRoute(mounts, unstubbed<MountEndpoints>("endpoints", { device: routes.mcp })));
    return Object.assign(app, { remembered, token: token ?? "" });
};

const post = async (app: Hono & { token: string }, body: unknown, token = app.token): Promise<Response> =>
    app.request("/mcp/laptop", {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify(body),
    });

const callTool = (name: string, args?: object) => ({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name, ...(args === undefined ? {} : { arguments: args }) } });
const answerOf = async (app: Hono & { token: string }, body: unknown): Promise<unknown> => (await post(app, body)).json();
const refusal = (text: string) => ({ jsonrpc: "2.0", id: 7, result: { content: [{ type: "text", text }], isError: true } });

test("a request is forwarded as it came and its answer returned, a notification delivered with nothing to answer", async () => {
    const mcp = jest.fn(async (_id: string, _payload: unknown) => ({ jsonrpc: "2.0", id: 9, result: { tools: [{ name: "run_command" }] } }));
    const app = routeFor({ mcp });
    expect(await answerOf(app, { jsonrpc: "2.0", id: 9, method: "tools/list" })).toEqual({ jsonrpc: "2.0", id: 9, result: { tools: [{ name: "run_command" }] } });
    expect((await post(app, { jsonrpc: "2.0", method: "notifications/initialized" })).status).toBe(202);
    expect(mcp.mock.calls).toEqual([
        ["laptop", { jsonrpc: "2.0", id: 9, method: "tools/list" }],
        ["laptop", { jsonrpc: "2.0", method: "notifications/initialized" }],
    ]);
});

test("a peer never enrolled, or not connected, is a readable JSON-RPC error, not a hanging call or an HTTP failure", async () => {
    expect(await answerOf(routeFor({ enrolled: false }), callTool("describe"))).toMatchObject({ error: { code: -32000, message: `no connected device named "laptop"` } });
    const offline = routeFor({
        online: false,
        mcp: async () => {
            throw new Error(`"laptop" is not connected right now`);
        },
    });
    expect(await answerOf(offline, callTool("describe"))).toMatchObject({ error: { code: -32000, message: `"laptop" is not connected right now` } });
});

test("an asleep peer still completes the handshake and lists the tools it last reported, or none", async () => {
    const tools = { tools: [{ name: "run_command" }] };
    const mcp = jest.fn();
    const asleep = routeFor({ online: false, knownTools: tools, mcp });
    expect(await answerOf(asleep, { jsonrpc: "2.0", id: 1, method: "initialize" })).toMatchObject({
        result: { capabilities: { tools: {} }, serverInfo: { name: "intentic-machine:laptop", version: "0.1.0" } },
    });
    expect(await answerOf(asleep, { jsonrpc: "2.0", id: 2, method: "tools/list" })).toMatchObject({ result: tools });
    expect(await answerOf(routeFor({ online: false, mcp }), { jsonrpc: "2.0", id: 2, method: "tools/list" })).toMatchObject({ result: { tools: [] } });
    expect(mcp).toHaveBeenCalledTimes(0);
});

test("a tuple a peer publishes as a boolean-closed array is repaired on the way to the model, and stays repaired offline", async () => {
    const published = {
        tools: [
            {
                name: "device",
                inputSchema: {
                    type: "object",
                    properties: { at: { type: "array", prefixItems: [{ type: "number" }, { type: "number" }], items: false } },
                },
            },
        ],
    };
    const app = routeFor({ mcp: async () => ({ jsonrpc: "2.0", id: 3, result: published }) });
    const answered = (await (await post(app, { jsonrpc: "2.0", id: 3, method: "tools/list" })).json()) as { result: unknown };
    const repaired = {
        tools: [
            {
                name: "device",
                inputSchema: {
                    type: "object",
                    properties: { at: { type: "array", prefixItems: [{ type: "number" }, { type: "number" }], maxItems: 2 } },
                },
            },
        ],
    };
    expect(answered.result).toEqual(repaired);
    expect(app.remembered).toEqual([repaired]);
});

test("the door's judgement is told the connection and the conversation of a call, and one it stops is a refusing tool result never forwarded", async () => {
    const mcp = jest.fn();
    const beforeCall = jest.fn(async () => ({ refusal: "Held for the owner." }));
    expect(await answerOf(routeFor({ mcp, beforeCall }), callTool("run_command"))).toEqual(refusal("Held for the owner."));
    // The conversation comes from the bearer's lease, never from the request: it is what the host command gate judges in.
    expect(beforeCall).toHaveBeenCalledWith(callTool("run_command"), { id: "laptop", conversationId: "conv-1" });
    expect(mcp).toHaveBeenCalledTimes(0);
});

// Not applied to a tool list: that's the peer's own account of itself, not something to wrap.
test("a tool call's answer goes through the door's seal, under the tool's name; a tool list does not", async () => {
    const answer = { jsonrpc: "2.0", id: 7, result: { content: [] } };
    const app = routeFor({ mcp: async () => answer, sealAnswer: (id, tool, sealed) => ({ sealed: `${id}:${tool}`, answer: sealed }) });
    expect(await answerOf(app, callTool("snapshot"))).toEqual({ sealed: "laptop:snapshot", answer });
    expect(await answerOf(app, { jsonrpc: "2.0", id: 7, method: "tools/list" })).not.toHaveProperty("sealed");
});

// A door may send a call elsewhere (the hosts door: a distro's own agent while its Windows side is down). Everything after
// the route is about where the call actually goes: the gate judges that connection and the call as it is sent.
test("a call the door routes elsewhere is judged and forwarded as routed; one its route refuses asks nobody", async () => {
    const mcp = jest.fn(async () => ({ jsonrpc: "2.0", id: 7, result: { content: [] } }));
    const beforeCall = jest.fn(async () => undefined);
    const routed = { jsonrpc: "2.0" as const, id: 7, method: "tools/call", params: { name: "run_command", arguments: { command: "ls" } } };
    const route = jest.fn(async (): Promise<PeerCallRoute> => ({ id: "laptop::wsl:arch", message: routed }));
    await post(routeFor({ mcp, beforeCall, route }), callTool("run_command", { command: "ls", in: "wsl:arch" }));
    expect(route).toHaveBeenCalledWith("laptop", expect.objectContaining({ id: 7 }), { conversationId: "conv-1" });
    expect(beforeCall).toHaveBeenCalledWith(routed, { id: "laptop::wsl:arch", conversationId: "conv-1" });
    expect(mcp).toHaveBeenCalledWith("laptop::wsl:arch", routed);

    const refusing = routeFor({ mcp, beforeCall, route: async () => ({ refusal: "Its WSL side arch is up." }) });
    expect(await answerOf(refusing, callTool("screenshot"))).toEqual(refusal("Its WSL side arch is up."));
    expect([beforeCall.mock.calls.length, mcp.mock.calls.length]).toEqual([1, 1]);
});

// The hello frame resolves which peer is knocking; the card decides whether anything still grants it a machine, and its
// config IS the grant pushed over the socket.
const laptopCard = { id: "laptop", kind: "device", config: { platform: "linux", shell: "on" } };

const admission = async (presented: Presented, cards: readonly (typeof laptopCard)[]) =>
    admitPeer<{ platform: string }>(
        { capabilities: { list: async () => cards } } as unknown as Services,
        door,
        { verify: async () => presented },
        "presented-token",
    );

const enrolled = (id: string, card = id): Presented => ({ kind: "enrolled", id, card });

// `retry: false` is the expensive verdict: it closes 1008, which ends the far end's dial loop for good. Only a store this
// daemon could read and that holds no such token earns it. An unreadable manifest reported as "not enrolled" is what used
// to unpair every connected machine over one file; and an enrollment no card holds is drift (a hand-edited manifest, a
// landed checkout, a recreate whose /work is still settling), not a withdrawal.
test.each<[string, Presented, object]>([
    ["enrolled, its card still granting it: attached with that card's config as its scopes", enrolled("laptop"), { id: "laptop", scopes: laptopCard.config }],
    ["a token the store read and does not hold: the one refusal that is final", { kind: "unknown" }, { refusal: "unauthorized", retry: false }],
    ["a manifest that could not be read: invited back", { kind: "unreadable", detail: "the file is not valid JSON" }, { refusal: expect.stringContaining("not valid JSON"), retry: true }],
    ["an enrollment no card holds: invited back", enrolled("ghost"), { refusal: expect.any(String), retry: true, id: "ghost", card: "ghost" }],
])("admission of %s", async (_what, presented, verdict) => {
    expect(await admission(presented, [laptopCard])).toEqual(verdict as never);
});

test("a stranger's thousand tokens are twenty lines, and an enrolled peer's refusal is still told", () => {
    const lines: string[] = [];
    const logger = { warn: (_data: object, message: string) => lines.push(message), info: () => undefined };
    const log = createRefusalLog(logger as never, "hosts");
    for (let token = 0; token < 1000; token += 1) {
        log.refused({ refusal: "unauthorized", retry: false }, `made-up-${String(token)}`);
    }
    expect(lines.length).toBe(20);
    log.refused({ refusal: "no capability card", retry: true, id: "mine", card: "mine" }, "a-real-token");
    expect(lines.length).toBe(21);
});

// The enroll door over an enrollment manifest this build cannot read: the doors' 503, never a 401 that sends the peer
// off for a new pairing nor a 500. That the pairing survives is the store's (peer-store.integration.test.ts).
test("enrolling against a manifest that cannot be read answers 503 naming the file, not a 500", async () => {
    const refused = new ManifestUnreadableError(join(HISTORY_ROOT, "host-enrollments.json"), "the file is not valid JSON");
    const store = {
        enroll: async () => {
            throw refused;
        },
    } as unknown as PeerStore<Record<never, never>>;
    const routes = createPeerRoutes({ logger: { warn: () => {} } } as unknown as Services, door, { store, hub: {} as unknown as Hub });
    const response = await new Hono().post("/enroll", routes.enroll).request("/enroll", { method: "POST", headers: { "x-intentic-pair": "the-pairing" } });
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: refused.message });
});

// The greeting runs inside a socket handler whose promise nobody awaits, so a rejection there is unhandled.
const greeting = (overrides: { pushed?: () => Promise<boolean>; describe?: () => Promise<unknown> } = {}) => {
    const order: string[] = [];
    const warned: Record<string, unknown>[] = [];
    const hub = {
        pushScopes: jest.fn(async () => {
            order.push("pushScopes");
            return (await overrides.pushed?.()) ?? true;
        }),
        observe: jest.fn(() => void order.push("observe")),
    };
    const client = {
        describe: jest.fn(async () => {
            order.push("describe");
            return (await overrides.describe?.()) ?? { os: "linux" };
        }),
        ping: async () => ({}),
    };
    const hangUp = jest.fn();
    const onConnected = jest.fn();
    const greeted = greetPeer({ logger: { warn: (data: Record<string, unknown>) => void warned.push(data) } } as unknown as Services, "hosts", hub, {
        id: "laptop",
        client,
        scopes: { shell: "on" },
        hangUp,
        onConnected,
    });
    return { greeted, order, warned, hangUp, onConnected, client };
};

test("a greeted peer gets its grant before it is asked what it is", async () => {
    const run = greeting();
    await run.greeted;
    expect(run.order).toEqual(["pushScopes", "describe", "observe"]);
    expect(run.onConnected).toHaveBeenCalledWith("laptop", { os: "linux" });
    expect(run.hangUp).toHaveBeenCalledTimes(0);
});

test("a socket that closes between hello and describe is logged and hung up, never an unhandled rejection", async () => {
    const run = greeting({
        describe: async () => {
            throw new Error("Cannot send message, WebSocket is not open.");
        },
    });
    await expect(run.greeted).resolves.toBeUndefined();
    expect(run.warned).toEqual([expect.objectContaining({ id: "laptop" })]);
    expect(run.hangUp).toHaveBeenCalledTimes(1);
    expect(run.onConnected).toHaveBeenCalledTimes(0);
});

// The hub already dropped the socket its push failed on; asking that socket anything else only fails again.
test("a grant the hub could not deliver ends the greeting without asking the peer anything", async () => {
    const run = greeting({ pushed: async () => false });
    await run.greeted;
    expect(run.order).toEqual(["pushScopes"]);
    expect(run.onConnected).toHaveBeenCalledTimes(0);
});

// A phone in a pocket holds no socket: a tool call wakes it and waits for it rather than answering "asleep" at once.
test("a tool call wakes an asleep peer that can be woken and waits for it, unless nothing was sent; listing its tools does not", async () => {
    let online = false;
    const wake = { send: jest.fn(async () => true), waitMs: 20_000 };
    const whenOnline = jest.fn(async () => (online = true));
    const mcp = async () => (online ? { jsonrpc: "2.0", id: 7, result: { content: [] } } : Promise.reject(new Error("asleep and did not come")));
    const app = routeFor({ online: false, knownTools: { tools: [] }, mcp, wake, whenOnline });
    await post(app, { jsonrpc: "2.0", id: 9, method: "tools/list" });
    expect(wake.send).toHaveBeenCalledTimes(0);
    wake.send.mockResolvedValueOnce(false);
    expect(await answerOf(app, callTool("screenshot"))).toMatchObject({ error: { message: "asleep and did not come" } });
    expect(whenOnline).toHaveBeenCalledTimes(0);
    expect(await answerOf(app, callTool("screenshot"))).toMatchObject({ result: { content: [] } });
    expect(whenOnline).toHaveBeenCalledWith("laptop", 20_000);
});

// The transport's own words reached agents verbatim, who retried commands that may have run (call-failure.ts). What a tool
// only reads is the peer's own listing.
test("a call dropped in transit is said as that, and as safe to call again only for a tool the peer lists as read-only", async () => {
    const app = routeFor({
        knownTools: { tools: [{ name: "screenshot", annotations: { readOnlyHint: true, destructiveHint: false } }, { name: "run_command" }] },
        mcp: async () => {
            throw new Error("[AsyncIdQueue] Queue[17] was closed or aborted while waiting for pulling.");
        },
    });
    expect(await answerOf(app, callTool("screenshot"))).toMatchObject({ error: { message: expect.stringContaining("it is safe to call again") } });
    expect(await answerOf(app, callTool("run_command"))).toMatchObject({ error: { message: expect.stringContaining("check before running it again") } });
});
