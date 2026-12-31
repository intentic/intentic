import { unstubbed } from "@intentic/testing";
import { Hono } from "hono";
import type { AppEnv } from "../../app-env.js";
import { createTurnMounts, digestOf, type InProcessServer, type MountTarget, type RpcMessage } from "./turn-mounts.js";
import { createTurnMountRoute, daemonEndpoint, type MountEndpoints } from "./turn-mounts.routes.js";

// Every daemon-hosted MCP server a turn mounts: one bearer per turn (a warm session's turns share their conversation's,
// one live turn at a time), a lease naming what it reaches, and the one door that holds a request to that lease before
// any target sees it.

const DAY_MS = 24 * 3_600_000;

const cardOf = (card: string): { readonly name: string; readonly target: MountTarget } => ({ name: card, target: { kind: "extension", extension: "acme", card, path: "mcp" } });
const BILLING = cardOf("billing");
const PAYROLL = cardOf("payroll");
const LAPTOP = { name: "laptop", target: { kind: "device", id: "laptop" } } as const;

// An in-process server that answers by echoing the method it was asked, and records whether it was closed.
const echoServer = () => {
    const close = jest.fn();
    const server: InProcessServer = {
        handle: async (message) => (message.id === undefined ? undefined : { jsonrpc: "2.0", id: message.id, result: { echoed: message.method } }),
        close,
    };
    return { close, web: { name: "web", target: { kind: "browser", router: server } } as const };
};

const mountsAt = (now: () => number = Date.now) => createTurnMounts({ baseUrl: () => "http://127.0.0.1:8787/mcp", now });
type Mounts = ReturnType<typeof mountsAt>;
// What a bearer reaches among the names asked: the target's kind, or why not.
const reached = (mounts: Mounts, token: string | undefined, ...names: string[]): string[] =>
    names.map((name) => {
        const reach = mounts.resolve(token, name);
        return "refused" in reach ? reach.refused : reach.target.kind;
    });

test("a turn's bearer reaches what that turn mounted, not what any other does, and is forgotten when it ends", () => {
    const mounts = mountsAt();
    const first = mounts.lease("conv-a", { granted: ["billing"] });
    const billing = first.open(BILLING);
    expect(billing).toEqual({ name: "billing", url: "http://127.0.0.1:8787/mcp/billing", token: billing.token });
    expect(mounts.resolve(billing.token, "billing")).toEqual({ target: BILLING.target, conversationId: "conv-a", turn: { granted: ["billing"], mounted: expect.any(Function) } });
    // At once with it: another turn of the conversation, another conversation's, and two of none.
    const tokens = [mounts.lease("conv-a"), mounts.lease("conv-b"), mounts.lease(), mounts.lease()].map((lease) => lease.open(LAPTOP).token);
    expect(new Set([billing.token, ...tokens]).size).toBe(5);
    expect(reached(mounts, billing.token, "billing", "laptop")).toEqual(["extension", "unleased"]);
    for (const token of tokens) {
        expect(reached(mounts, token, "billing", "laptop")).toEqual(["unleased", "device"]);
    }
    first.release();
    expect(reached(mounts, billing.token, "billing")).toEqual(["unknown"]);
    expect(reached(mounts, tokens[0], "laptop")).toEqual(["device"]);
    expect(["forged", "", undefined].flatMap((token) => reached(mounts, token, "billing"))).toEqual(["unknown", "unknown", "unknown"]);
    // A turn that mounts nothing mints nothing, and its release is harmless.
    mounts.lease("conv-empty").release();
});

test("a warm session keeps its conversation's bearer across turns, each reaching only what it mounted, and none in between", () => {
    const mounts = mountsAt();
    const warm = () => mounts.lease("conv-a", { warmSession: true });
    const first = warm();
    const { token } = first.open(BILLING);
    // One that starts while another holds the bearer gets its own.
    const concurrent = warm();
    const own = concurrent.open(LAPTOP).token;
    expect(own).not.toBe(token);
    expect([...reached(mounts, own, "billing"), ...reached(mounts, token, "laptop")]).toEqual(["unleased", "unleased"]);
    concurrent.release();
    expect(reached(mounts, own, "laptop")).toEqual(["unknown"]);
    first.release();
    expect(reached(mounts, token, "billing")).toEqual(["unleased"]);
    expect(warm().open(LAPTOP).token).toBe(token);
    // A stale release of the earlier turn takes nothing from the later one.
    first.release();
    expect(reached(mounts, token, "laptop", "billing")).toEqual(["device", "unleased"]);
});

// A shell route to a device (device-door.routes.ts) asks whether the conversation holds that machine.
test("a conversation reaches exactly the peers its live turns mount, a card of the devices server included", () => {
    const mounts = mountsAt();
    const turns = [mounts.lease("conv-a"), mounts.lease("conv-a")];
    turns[0]?.open({ name: "devices", target: { kind: "devices", ids: ["rog", "omen"] } });
    turns[1]?.open(LAPTOP);
    const reaches = (conversation: string, kind: "device" | "webext" | "phone", id: string) => mounts.reaches(conversation, { kind, id });
    expect([reaches("conv-a", "device", "omen"), reaches("conv-a", "device", "laptop")]).toEqual([true, true]);
    expect([reaches("conv-a", "device", "z440"), reaches("conv-a", "webext", "rog"), reaches("conv-a", "phone", "laptop"), reaches("conv-b", "device", "rog")]).toEqual([false, false, false, false]);
    expect([...mounts.mountedIn("conv-a").keys()]).toEqual(["devices", "laptop"]);
    turns[0]?.release();
    expect([reaches("conv-a", "device", "omen"), reaches("conv-a", "device", "laptop")]).toEqual([false, true]);
    turns[1]?.release();
    expect(mounts.holdingIn("conv-a")).toBeUndefined();
});

test("a turn's servers close once: with its lease, at once when mounted after it ended, a day on when nobody released it, or with the daemon", () => {
    let clock = 1_000;
    const mounts = mountsAt(() => clock);
    const [released, late, abandoned, live] = [echoServer(), echoServer(), echoServer(), echoServer()];
    const lease = mounts.lease("conv-a");
    const { token } = lease.open(released.web);
    // An extension's call still running past its turn holds this, and reaches nothing through it by then.
    const holding = mounts.holdingIn("conv-a");
    expect([...(holding?.mounted().keys() ?? [])]).toEqual(["web"]);
    lease.release();
    lease.release();
    expect(holding?.mounted().size).toBe(0);
    lease.open(late.web);
    const forgotten = mounts.lease("conv-a").open(abandoned.web).token;
    expect([released, late, abandoned].map(({ close }) => close.mock.calls.length)).toEqual([1, 1, 0]);
    expect(reached(mounts, token, "web")).toEqual(["unknown"]);
    clock += DAY_MS + 1;
    const held = mounts.lease("conv-b").open(live.web).token;
    expect(abandoned.close).toHaveBeenCalledTimes(1);
    expect(reached(mounts, forgotten, "web")).toEqual(["unknown"]);
    mounts.closeAll();
    expect(live.close).toHaveBeenCalledTimes(1);
    expect(reached(mounts, held, "web")).toEqual(["unknown"]);
});

// ---- the door -------------------------------------------------------------------------------------------------------

const doorFor = (mask?: Parameters<typeof createTurnMountRoute>[3]) => {
    const mounts = mountsAt();
    const extension = jest.fn(async () => new Response("forwarded", { status: 200 }));
    const device = jest.fn(async (_target: { readonly id: string }, message: RpcMessage) => ({ jsonrpc: "2.0" as const, id: message.id ?? null, result: { device: true } }));
    const route = createTurnMountRoute(
        mounts,
        unstubbed<MountEndpoints>("endpoints", { browser: (target, message, call) => target.router.handle(message, call.signal), daemon: daemonEndpoint, device, extension }),
        undefined,
        mask,
    );
    const app = new Hono<AppEnv>().all("/mcp/:mount", route);
    const send = async (name: string, token: string | undefined, body?: object | string, method = "POST") => {
        const answer = await app.request(`/mcp/${name}`, {
            method,
            headers: { ...(token === undefined ? {} : { authorization: `Bearer ${token}` }), "content-type": "application/json" },
            ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
        });
        const text = await answer.text();
        return { status: answer.status, body: text.startsWith("{") || text.startsWith("[") ? JSON.parse(text) : text };
    };
    return { mounts, send, extension, device };
};
const PING = { jsonrpc: "2.0", id: 1, method: "ping" };
const PONG = { jsonrpc: "2.0", id: 1, result: { echoed: "ping" } };
const NOTE = { jsonrpc: "2.0", method: "notifications/initialized" };

test("the door speaks the transport's edge: a message, a batch, a notification, what is no JSON, and no stream to open", async () => {
    const { mounts, send } = doorFor();
    const { token } = mounts.lease("conv-a").open(echoServer().web);
    expect(await send("web", token, PING)).toEqual({ status: 200, body: PONG });
    expect(await send("web", token, [PING, NOTE])).toEqual({ status: 200, body: [PONG] });
    expect((await send("web", token, NOTE)).status).toBe(202);
    expect(await send("web", token, "{not json")).toEqual({ status: 400, body: { jsonrpc: "2.0", id: null, error: { code: -32700, message: "invalid json" } } });
    expect((await send("web", token, undefined, "GET")).status).toBe(405);
    // A client hanging up leaves the mount standing.
    expect((await send("web", token, undefined, "DELETE")).status).toBe(204);
    expect((await send("web", token, PING)).status).toBe(200);
});

// Cursor's client gives up at 60 s and cannot be told longer: the lease says so, and a peer is handed it with each call
// to fit what it does to it (browser/webext-client-ceiling.ts).
test("the door hands a peer its message with the conversation the bearer belongs to and the turn's client ceiling", async () => {
    const { mounts, send, device } = doorFor();
    const { token } = mounts.lease("conv-a", { clientCeilingMs: 60_000 }).open(LAPTOP);
    const call = { jsonrpc: "2.0", id: 4, method: "tools/call" };
    expect((await send("laptop", token, call)).body).toEqual({ jsonrpc: "2.0", id: 4, result: { device: true } });
    expect(device).toHaveBeenCalledWith(LAPTOP.target, call, expect.objectContaining({ name: "laptop", conversationId: "conv-a", clientCeilingMs: 60_000 }));
});

// A contact's server answers in this process like the daemon's own, and none of theirs wraps it in a hold: ten minutes of
// its run_command read as a silent turn to a loop with a 120 s limit (2026-12-23).
test("a call to a server of this process holds the turn's watchdog while it runs, even one that fails, and a listing does not", async () => {
    const { mounts, send } = doorFor();
    const lease = mounts.lease("conv-a");
    let held = 0;
    const during: number[] = [];
    const server: InProcessServer = {
        handle: async (message) => {
            during.push(held);
            if (message.id === 3) {
                throw new Error("the contact went away");
            }
            return { jsonrpc: "2.0", id: message.id ?? null, result: {} };
        },
        close: () => undefined,
    };
    const { token } = lease.open({ name: "ops", target: { kind: "daemon", server } });
    lease.holdWith(() => {
        held += 1;
        return () => {
            held -= 1;
        };
    });
    await send("ops", token, { jsonrpc: "2.0", id: 1, method: "tools/list" });
    for (const id of [2, 3]) {
        await send("ops", token, { jsonrpc: "2.0", id, method: "tools/call", params: { name: "run_command", arguments: {} } });
    }
    expect({ during, after: held }).toEqual({ during: [0, 1, 1], after: 0 });
});

test("the door refuses a bearer before any target sees it: forged, another turn's, or one whose turn ended", async () => {
    const { mounts, send, extension, device } = doorFor();
    const turnA = mounts.lease("conv-a");
    const a = turnA.open(BILLING).token;
    const sameConversation = mounts.lease("conv-a").open(LAPTOP).token;
    const other = mounts.lease("conv-b").open(PAYROLL).token;
    const warm = mounts.lease("conv-w", { warmSession: true });
    const idle = warm.open(BILLING).token;
    warm.release();
    const statuses = async (...asked: [name: string, token: string | undefined][]) => Promise.all(asked.map(async ([name, token]) => (await send(name, token, PING)).status));
    expect(await statuses(["billing", "forged"], ["billing", undefined])).toEqual([401, 401]);
    expect(await statuses(["billing", other], ["payroll", a], ["billing", sameConversation], ["laptop", a], ["billing", idle])).toEqual([403, 403, 403, 403, 403]);
    expect([extension.mock.calls, device.mock.calls]).toEqual([[], []]);
    expect(await statuses(["billing", a], ["laptop", sameConversation])).toEqual([200, 200]);
    turnA.release();
    expect(await statuses(["billing", a])).toEqual([401]);
    expect(extension).toHaveBeenCalledTimes(1);
});

// 2026-10-25: only Claude, Pi and Cursor masked what a tool answered, so a script the code server ran could print a
// resolved secret straight to a Codex, OpenCode, ACP or Muse model. The door is where every mounted call's result passes.
test("the door masks what a mounted tool answered, and passes a listing as it came", async () => {
    const { mounts, send } = doorFor(async (result) => JSON.parse(JSON.stringify(result).replaceAll("s3cr3t-value", "<masked:api>")));
    const leak = { content: [{ type: "text", text: "token=s3cr3t-value" }] };
    const server: InProcessServer = { handle: async (message) => ({ jsonrpc: "2.0", id: message.id ?? null, result: leak }), close: () => undefined };
    const { token } = mounts.lease("conv-a").open({ name: "code", target: { kind: "daemon", server } });
    expect((await send("code", token, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "run", arguments: {} } })).body.result).toEqual({
        content: [{ type: "text", text: "token=<masked:api>" }],
    });
    expect((await send("code", token, { jsonrpc: "2.0", id: 2, method: "tools/list" })).body.result).toEqual(leak);
});

// Its agent outlived the daemon that gave it the bearer, of which this one only ever knew the digest.
test("a bearer of an earlier daemon's reaches what the turn that goes on mounted, until that turn ends", () => {
    const mounts = mountsAt();
    const lease = mounts.lease("conv-a");
    const { token } = lease.open(LAPTOP);
    mounts.adopt(digestOf("before"), String(token));
    expect(reached(mounts, "before", "laptop", "billing")).toEqual(["device", "unleased"]);
    // Named for a turn that is none.
    mounts.adopt(digestOf("stray"), "no-turn's");
    expect(reached(mounts, "stray", "laptop")).toEqual(reached(mounts, "made-up", "laptop"));
    lease.release();
    expect(reached(mounts, "before", "laptop")).toEqual(reached(mounts, "made-up", "laptop"));
});
