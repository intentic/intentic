import { join } from "node:path";
import { HISTORY_ROOT } from "@intentic/constants";
import { PairingAnswerSchema } from "@intentic/sandbox-contract/schemas/short-codes";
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
import { redeemCodes } from "./redeem-codes.js";
import { ManifestUnreadableError } from "../store/json-file.js";

// A door's two documents on /history: a browser's, whose records carry nothing beside the digest.
const BROWSER_DOCUMENTS = { enrollments: webextEnrollmentsDocument, consumed: webextPairConsumedDocument };

// A peer's MCP bridge, reached the way a turn reaches it: mounted on a turn's lease and served by the daemon's one MCP
// door on a bare Hono. Pins the bridge's decisions (what an unknown or offline peer looks like, verbatim forwarding)
// plus its two hooks (judgement before a call, seal on the answer).

const door: PeerDoor<{ type: "hello"; token: string; version: string }, { version: string }, Record<never, never>> = {
    slug: "hosts",
    noun: "device",
    listKey: "hosts",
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
        summaries: async () => [],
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

test("a request without a live mount bearer is refused", async () => {
    expect((await post(routeFor(), { jsonrpc: "2.0", id: 1, method: "tools/list" }, "wrong")).status).toBe(401);
});

test("a peer that was never enrolled is a readable error naming the door's noun, not a hanging call", async () => {
    const response = await post(routeFor({ enrolled: false }), { jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ jsonrpc: "2.0", id: 1, error: { code: -32000, message: `no connected device named "laptop"` } });
});

test("a request is forwarded verbatim and its answer returned unchanged", async () => {
    const mcp = jest.fn(async () => ({ jsonrpc: "2.0", id: 9, result: { tools: [{ name: "run_command" }] } }));
    const response = await post(routeFor({ mcp }), { jsonrpc: "2.0", id: 9, method: "tools/list" });
    expect(mcp).toHaveBeenCalledWith("laptop", { jsonrpc: "2.0", id: 9, method: "tools/list" });
    expect(await response.json()).toEqual({ jsonrpc: "2.0", id: 9, result: { tools: [{ name: "run_command" }] } });
});

// A notification has nothing to answer; replying is a protocol violation the MCP client reports as noise.
test("a notification is delivered and answered 202 with no body", async () => {
    const mcp = jest.fn(async () => undefined);
    const response = await post(routeFor({ mcp }), { jsonrpc: "2.0", method: "notifications/initialized" });
    expect(response.status).toBe(202);
    expect(mcp).toHaveBeenCalledTimes(1);
});

test("an offline peer answers as a readable JSON-RPC error, not an HTTP failure", async () => {
    const app = routeFor({
        mcp: async () => {
            throw new Error(`"laptop" is not connected right now`);
        },
    });
    const response = await post(app, { jsonrpc: "2.0", id: 4, method: "tools/call" });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ jsonrpc: "2.0", id: 4, error: { code: -32000, message: `"laptop" is not connected right now` } });
});

test("an asleep peer still completes the handshake under the door's server name and its last build", async () => {
    const mcp = jest.fn();
    const response = await post(routeFor({ online: false, mcp }), { jsonrpc: "2.0", id: 1, method: "initialize" });
    const body = (await response.json()) as { result: { capabilities: Record<string, unknown>; serverInfo: { name: string; version: string } } };
    expect(body.result.capabilities).toHaveProperty("tools");
    expect(body.result.serverInfo).toEqual({ name: "intentic-machine:laptop", version: "0.1.0" });
    expect(mcp).not.toHaveBeenCalled();
});

test("an asleep peer lists the tools it last reported, and one that never connected lists nothing", async () => {
    const tools = { tools: [{ name: "run_command" }] };
    expect(await (await post(routeFor({ online: false, knownTools: tools }), { jsonrpc: "2.0", id: 2, method: "tools/list" })).json()).toEqual({
        jsonrpc: "2.0",
        id: 2,
        result: tools,
    });
    expect(await (await post(routeFor({ online: false }), { jsonrpc: "2.0", id: 2, method: "tools/list" })).json()).toEqual({
        jsonrpc: "2.0",
        id: 2,
        result: { tools: [] },
    });
});

test("a live tools/list is remembered, which is what makes the offline answer possible", async () => {
    const app = routeFor({ mcp: async () => ({ jsonrpc: "2.0", id: 3, result: { tools: [{ name: "screenshot" }] } }) });
    await post(app, { jsonrpc: "2.0", id: 3, method: "tools/list" });
    expect(app.remembered).toEqual([{ tools: [{ name: "screenshot" }] }]);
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

test("a tool call on an asleep peer is not answered locally", async () => {
    const mcp = jest.fn(async () => {
        throw new Error("is not connected right now");
    });
    await post(routeFor({ online: false, mcp }), { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "describe" } });
    expect(mcp).toHaveBeenCalledTimes(1);
});

test("a call the door's judgement stops is answered as a refusing tool result and never forwarded", async () => {
    const mcp = jest.fn();
    const app = routeFor({
        mcp,
        beforeCall: async (payload) => ((payload as { id?: number }).id === 7 ? { refusal: "Held for the owner." } : undefined),
    });
    const response = await post(app, { jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "run_command" } });
    expect(await response.json()).toEqual({
        jsonrpc: "2.0",
        id: 7,
        result: { content: [{ type: "text", text: "Held for the owner." }], isError: true },
    });
    expect(mcp).not.toHaveBeenCalled();
});

// Not applied to a tool list: that's the peer's own account of itself, not something to wrap.
test("a tool call's answer goes through the door's seal, under the tool's name; a tool list does not", async () => {
    const sealAnswer = jest.fn((id: string, tool: string, answer: unknown) => ({ sealed: `${id}:${tool}`, answer }));
    const app = routeFor({ mcp: async () => ({ jsonrpc: "2.0", id: 1, result: { content: [] } }), sealAnswer });
    const call = await post(app, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "snapshot" } });
    expect(await call.json()).toEqual({ sealed: "laptop:snapshot", answer: { jsonrpc: "2.0", id: 1, result: { content: [] } } });
    await post(app, { jsonrpc: "2.0", id: 2, method: "tools/list" });
    expect(sealAnswer).toHaveBeenCalledTimes(1);
});

test("the optional server→client stream is refused honestly rather than left open", async () => {
    const app = routeFor();
    const response = await app.request("/mcp/laptop", { method: "GET", headers: { authorization: `Bearer ${app.token}` } });
    expect(response.status).toBe(405);
});

test("a session teardown is accepted", async () => {
    const app = routeFor();
    const response = await app.request("/mcp/laptop", { method: "DELETE", headers: { authorization: `Bearer ${app.token}` } });
    expect(response.status).toBe(204);
});

test("a door without a bridge answers every message with that, and reaches for no peer", async () => {
    const { mcp: _bridge, ...silent } = door;
    const routes = createPeerRoutes({ logger: { warn: () => {} } } as unknown as Services, silent, {
        store: {} as PeerStore<Record<never, never>>,
        hub: {} as Hub,
        summaries: async () => [],
    });
    const call = { name: "laptop", conversationId: undefined, signal: new AbortController().signal };
    expect(await routes.mcp({ id: "laptop" }, { jsonrpc: "2.0", id: 1, method: "tools/list" }, call)).toEqual({
        jsonrpc: "2.0",
        id: 1,
        error: { code: -32601, message: "a device has no MCP bridge" },
    });
});

// The conversation comes from the bearer's lease, never from the request: it is what the host command gate judges in.
test("the door's judgement is told which machine and which conversation a call came from", async () => {
    const beforeCall = jest.fn(async () => undefined);
    await post(routeFor({ beforeCall }), { jsonrpc: "2.0", id: 8, method: "tools/call", params: { name: "run_command" } });
    expect(beforeCall).toHaveBeenCalledWith(
        { jsonrpc: "2.0", id: 8, method: "tools/call", params: { name: "run_command" } },
        { id: "laptop", conversationId: "conv-1" },
    );
});

// A door may send a call elsewhere (the hosts door: a distro's own agent while its Windows side is down). Everything after
// the route is about where the call actually goes: the gate judges that connection and the call as it is sent.
test("a call the door routes elsewhere is judged and forwarded as routed", async () => {
    const mcp = jest.fn(async () => ({ jsonrpc: "2.0", id: 11, result: { content: [] } }));
    const beforeCall = jest.fn(async () => undefined);
    const routed = { jsonrpc: "2.0" as const, id: 11, method: "tools/call", params: { name: "run_command", arguments: { command: "ls" } } };
    const route = jest.fn(async (): Promise<PeerCallRoute> => ({ id: "laptop::wsl:arch", message: routed }));
    await post(routeFor({ mcp, beforeCall, route }), {
        jsonrpc: "2.0",
        id: 11,
        method: "tools/call",
        params: { name: "run_command", arguments: { command: "ls", in: "wsl:arch" } },
    });
    // Told which conversation the call comes from, which the hosts door stamps on an app_stop (host-call-route.ts).
    expect(route).toHaveBeenCalledWith("laptop", expect.objectContaining({ id: 11 }), { conversationId: "conv-1" });
    expect(beforeCall).toHaveBeenCalledWith(routed, { id: "laptop::wsl:arch", conversationId: "conv-1" });
    expect(mcp).toHaveBeenCalledWith("laptop::wsl:arch", routed);
});

test("a call the door's route refuses is answered as a refusing tool result, asking nobody and forwarding nothing", async () => {
    const mcp = jest.fn();
    const beforeCall = jest.fn(async () => undefined);
    const app = routeFor({ mcp, beforeCall, route: async () => ({ refusal: "Its WSL side arch is up." }) });
    const response = await post(app, { jsonrpc: "2.0", id: 12, method: "tools/call", params: { name: "screenshot" } });
    expect(await response.json()).toEqual({
        jsonrpc: "2.0",
        id: 12,
        result: { content: [{ type: "text", text: "Its WSL side arch is up." }], isError: true },
    });
    expect(beforeCall).not.toHaveBeenCalled();
    expect(mcp).not.toHaveBeenCalled();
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

test("an enrolled peer whose card still grants it attaches with that card's config as its scopes", async () => {
    expect(await admission(enrolled("laptop"), [laptopCard])).toEqual({ id: "laptop", scopes: laptopCard.config });
});

// `retry: false` is the expensive verdict: it closes 1008, which ends the far end's dial loop for good. Only a store
// this daemon could read and that holds no such token earns it.
test("a token the store read and does not hold is the one refusal that is final", async () => {
    expect(await admission({ kind: "unknown" }, [laptopCard])).toEqual({ refusal: "unauthorized", retry: false });
});

// A manifest this build could not parse answers `verify` with the same empty list an empty one does. Reporting that as
// "not enrolled" is what used to unpair every connected machine over one unreadable file.
test("an enrollment manifest that could not be read refuses without spending the pairing", async () => {
    const refused = await admission({ kind: "unreadable", detail: "the file is not valid JSON" }, [laptopCard]);
    expect(refused).toMatchObject({ retry: true });
    expect("refusal" in refused && refused.refusal).toContain("not valid JSON");
});

// The state this exists for: a card removed while the enrollment survived (a hand-edited manifest, a landed checkout,
// a recreate whose /work is still settling). Attaching would run on scopes nobody is granting any more — but the card
// lives in the workspace and the enrollment does not, so its absence is drift, not a withdrawal. peers/invariant.ts
// reports it and dropping the enrollment is what makes it final.
test("an enrollment no card holds is refused, and invited back rather than unpaired", async () => {
    expect(await admission(enrolled("ghost"), [laptopCard])).toEqual({
        refusal: `no capability card grants this device anything right now`,
        retry: true,
        id: "ghost",
        card: "ghost",
    });
});

// The ghost above redials every 30 seconds; its refusal used to be one anonymous warn line per knock.
test("a peer refused on every redial is one line naming it, then the count, then one line when it is let in", () => {
    const lines: { level: string; data: Record<string, unknown>; message: string }[] = [];
    const logger = {
        warn: (data: Record<string, unknown>, message: string) => void lines.push({ level: "warn", data, message }),
        info: (data: Record<string, unknown>, message: string) => void lines.push({ level: "info", data, message }),
    };
    const clock = { at: 0 };
    const log = createRefusalLog(logger as never, "hosts", () => clock.at);
    const ghost = { refusal: "no capability card grants this device anything right now", retry: true, id: "ghost", card: "ghost" };
    for (let knock = 0; knock <= 120; knock += 1) {
        log.refused(ghost, "presented-token");
        clock.at += 30_000;
    }
    log.refused({ refusal: "unauthorized", retry: false }, "another-token");
    log.admitted("ghost");
    expect(lines.map((line) => [line.level, line.message])).toEqual([
        ["warn", "hosts: refused a socket"],
        ["warn", "hosts: refused a socket"],
        ["warn", "hosts: refused a socket"],
        ["info", "hosts: admitted a peer it had been refusing"],
    ]);
    expect(lines[0]?.data).toMatchObject({ id: "ghost", card: "ghost", retry: true });
    // An hour of knocks every 30 seconds folds into one count.
    expect(lines[1]?.data).toMatchObject({ id: "ghost", repeated: 119 });
    // A token nothing holds is told apart by its fingerprint, never the token itself.
    expect(lines[2]?.data["token"]).toMatch(/^[0-9a-f]{8}$/);
    expect(lines[3]?.data).toMatchObject({ id: "ghost", repeated: 0 });
});

// The enroll door over an enrollment manifest this build cannot read: the doors' 503, never a 401 that sends the peer
// off for a new pairing nor a 500. That the pairing survives is the store's (peer-store.integration.test.ts).
const enrollWith = (store: Pick<PeerStore<Record<never, never>>, "enroll">) => {
    const routes = createPeerRoutes({ logger: { warn: () => {} } } as unknown as Services, door, {
        store: store as PeerStore<Record<never, never>>,
        hub: {} as unknown as Hub,
        summaries: async () => [],
    });
    const app = new Hono().post("/enroll", routes.enroll);
    return async (): Promise<Response> => app.request("/enroll", { method: "POST", headers: { "x-intentic-pair": "the-pairing" } });
};

test("enrolling against a manifest that cannot be read answers 503 naming the file, not a 500", async () => {
    const refused = new ManifestUnreadableError(join(HISTORY_ROOT, "host-enrollments.json"), "the file is not valid JSON");
    const response = await enrollWith({
        enroll: async () => {
            throw refused;
        },
    })();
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
    expect(run.hangUp).not.toHaveBeenCalled();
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
    expect(run.onConnected).not.toHaveBeenCalled();
});

// The hub already dropped the socket its push failed on; asking that socket anything else only fails again.
test("a grant the hub could not deliver ends the greeting without asking the peer anything", async () => {
    const run = greeting({ pushed: async () => false });
    await run.greeted;
    expect(run.client.describe).not.toHaveBeenCalled();
    expect(run.hangUp).not.toHaveBeenCalled();
    expect(run.onConnected).not.toHaveBeenCalled();
});

// A phone in a pocket holds no socket: a tool call wakes it and waits for it rather than answering "asleep" at once.
test("a tool call to an asleep peer that can be woken wakes it, waits for it, and is answered by it", async () => {
    let online = false;
    const send = jest.fn(async () => true);
    const whenOnline = jest.fn(async () => {
        online = true;
        return true;
    });
    const mcp = jest.fn(async () => (online ? { jsonrpc: "2.0", id: 7, result: { content: [] } } : Promise.reject(new Error("asleep"))));
    const app = routeFor({ online: false, mcp, wake: { send, waitMs: 20_000 }, whenOnline });
    const answered = (await (await post(app, { jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "screenshot" } })).json()) as {
        result?: unknown;
    };
    expect(send).toHaveBeenCalledWith("laptop");
    expect(whenOnline).toHaveBeenCalledWith("laptop", 20_000);
    expect(answered.result).toEqual({ content: [] });
});

test("a peer that could not be woken answers asleep at once, without waiting out the deadline", async () => {
    const whenOnline = jest.fn(async () => true);
    const mcp = jest.fn(async () => {
        throw new Error("asleep and did not come");
    });
    const app = routeFor({ online: false, mcp, wake: { send: async () => false, waitMs: 20_000 }, whenOnline });
    const answered = (await (await post(app, { jsonrpc: "2.0", id: 8, method: "tools/call", params: { name: "screenshot" } })).json()) as {
        error?: { message: string };
    };
    expect(whenOnline).not.toHaveBeenCalled();
    expect(answered.error?.message).toBe("asleep and did not come");
});

test("listing an asleep peer's tools does not wake it", async () => {
    const send = jest.fn(async () => true);
    const app = routeFor({ online: false, knownTools: { tools: [] }, wake: { send, waitMs: 20_000 } });
    await post(app, { jsonrpc: "2.0", id: 9, method: "tools/list" });
    expect(send).not.toHaveBeenCalled();
});

// A door whose install command carries a short code (the device door) answers one beside the pairing token, which
// stays exactly as before; a door without one answers the token alone.
const pairWith = (codes: "device" | undefined) => {
    const services = {
        logger: { warn: () => {} },
        auth: undefined,
        capabilities: { list: async () => [{ id: "laptop", kind: "device", config: {} }] },
        redeemCodes: redeemCodes(),
    } as unknown as Services;
    const store = {
        cardFor: (id: string) => id,
        mintPairing: () => ({ token: "pair-token", expiresIn: 600 }),
    } as unknown as PeerStore<Record<never, never>>;
    const routes = createPeerRoutes(services, door, { store, hub: {} as unknown as Hub, summaries: async () => [], ...(codes === undefined ? {} : { codes }) });
    const app = new Hono().post("/pair", routes.pair);
    return { services, pair: async () => (await app.request("/pair?id=laptop", { method: "POST" })).json() };
};

test("the device door's pairing answers a short code that redeems for its token", async () => {
    const { services, pair } = pairWith("device");
    const answer = PairingAnswerSchema.parse(await pair());
    expect(answer).toMatchObject({ token: "pair-token", expiresIn: 600 });
    expect(services.redeemCodes.redeem(answer.code)).toEqual({ kind: "device", pairToken: "pair-token" });
});

test("a door without codes answers its pairing unchanged", async () => {
    expect(await pairWith(undefined).pair()).toEqual({ token: "pair-token", expiresIn: 600 });
});

// The transport's own words ("[AsyncIdQueue] Queue[17] was closed…", "The operation timed out.") reached agents
// verbatim, who read them as a broken tool and retried commands that may have run. Each is said as what happened.
test("a call the peer dropped or never answered is said as that, and may still have run", async () => {
    const dropped = routeFor({
        mcp: async () => {
            throw new Error("[AsyncIdQueue] Queue[17] was closed or aborted while waiting for pulling.");
        },
    });
    const droppedAnswer = (await (await post(dropped, { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "run_command" } })).json()) as {
        error: { message: string };
    };
    expect(droppedAnswer.error.message).toBe(
        `"laptop" dropped its connection while the run_command call was running (the device went to sleep, lost its network, or its agent restarted). It may or may not have finished there: check before running it again.`,
    );
    const slow = routeFor({
        mcp: async () => {
            throw new DOMException("The operation timed out.", "TimeoutError");
        },
    });
    const slowAnswer = (await (await post(slow, { jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "run_command" } })).json()) as {
        error: { message: string };
    };
    expect(slowAnswer.error.message).toBe(
        `"laptop" did not answer the run_command call within 60 s, so the bridge stopped waiting. It may still be running on that device: check its result before running it again.`,
    );
});

// A dropped read changed nothing: the peer's own listing marks it read-only, and the agent is told it may call again.
test("a dropped call to a tool the peer lists as read-only is said to be safe to call again", async () => {
    const app = routeFor({
        knownTools: { tools: [{ name: "screenshot", annotations: { readOnlyHint: true, destructiveHint: false } }, { name: "run_command" }] },
        mcp: async () => {
            throw new Error("[AsyncIdQueue] Queue[17] was closed or aborted while waiting for pulling.");
        },
    });
    const call = (name: string) => post(app, { jsonrpc: "2.0", id: 7, method: "tools/call", params: { name } });
    expect(await (await call("screenshot")).json()).toMatchObject({
        error: {
            message: `"laptop" dropped its connection while the screenshot call was running (the device went to sleep, lost its network, or its agent restarted). It only reads, so nothing changed there: it is safe to call again once "laptop" is back.`,
        },
    });
    expect(await (await call("run_command")).json()).toMatchObject({ error: { message: expect.stringContaining("check before running it again") } });
});
