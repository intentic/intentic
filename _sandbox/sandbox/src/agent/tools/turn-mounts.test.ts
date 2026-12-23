import { unstubbed } from "@intentic/testing";
import { Hono } from "hono";
import type { AppEnv } from "../../app-env.js";
import { createTurnMounts, type InProcessServer, type RpcMessage } from "./turn-mounts.js";
import { createTurnMountRoute, daemonEndpoint, type MountEndpoints } from "./turn-mounts.routes.js";

// Every daemon-hosted MCP server a turn mounts: one bearer per turn (a warm session's turns share their conversation's,
// one live turn at a time), a lease naming what it reaches, and the one door that holds a request to that lease before
// any target sees it.

const DAY_MS = 24 * 3_600_000;

// An in-process server that answers by echoing the method it was asked, and records whether it was closed.
const echoServer = (): InProcessServer & { readonly closed: () => number } => {
    let closed = 0;
    return {
        handle: async (message) => (message.id === undefined ? undefined : { jsonrpc: "2.0", id: message.id, result: { echoed: message.method } }),
        close: () => {
            closed += 1;
        },
        closed: () => closed,
    };
};

const mountsAt = (now?: () => number) => createTurnMounts({ baseUrl: () => "http://127.0.0.1:8787/mcp", ...(now === undefined ? {} : { now }) });

test("a warm session keeps its conversation's bearer across its turns, and each turn's lease reaches only what that turn mounted", () => {
    const mounts = mountsAt();
    const first = mounts.lease("conv-a", { warmSession: true });
    const billing = first.open({ name: "billing", target: { kind: "extension", extension: "acme", card: "billing", path: "mcp" } });
    expect(billing).toEqual({ name: "billing", url: "http://127.0.0.1:8787/mcp/billing", token: billing.token });
    expect(mounts.resolve(billing.token, "billing")).toEqual({
        target: { kind: "extension", extension: "acme", card: "billing", path: "mcp" },
        conversationId: "conv-a",
        // What the turn holds, read live (2026-11-26): nothing granted here.
        turn: { granted: [], mounted: expect.any(Function) },
    });
    expect(mounts.resolve(billing.token, "payroll")).toEqual({ refused: "unleased" });

    first.release();
    // Between turns the bearer is known and reaches nothing.
    expect(mounts.resolve(billing.token, "billing")).toEqual({ refused: "unleased" });

    // The next turn gets the same bearer and the same URL for a server of the same name (an ACP session keeps both),
    // leased that turn's own targets.
    const second = mounts.lease("conv-a", { warmSession: true });
    const laptop = second.open({ name: "laptop", target: { kind: "device", id: "laptop" } });
    expect(laptop.token).toBe(billing.token);
    expect(mounts.resolve(laptop.token, "laptop")).toEqual({ target: { kind: "device", id: "laptop" }, conversationId: "conv-a", turn: { granted: [], mounted: expect.any(Function) } });
    expect(mounts.resolve(laptop.token, "billing")).toEqual({ refused: "unleased" });
    // A stale release of the earlier turn takes nothing from the later one.
    first.release();
    expect(mounts.resolve(laptop.token, "laptop")).toMatchObject({ target: { kind: "device", id: "laptop" } });
});

test("every other turn has a bearer of its own, forgotten when that turn ends, even between turns of one conversation", () => {
    const mounts = mountsAt();
    const first = mounts.lease("conv-a");
    const billing = first.open({ name: "billing", target: { kind: "extension", extension: "acme", card: "billing", path: "mcp" } });
    const second = mounts.lease("conv-a");
    const laptop = second.open({ name: "laptop", target: { kind: "device", id: "laptop" } });
    expect(laptop.token).not.toBe(billing.token);
    // Both run at once: each bearer reaches its own turn's mounts, and never the other's.
    expect(mounts.resolve(billing.token, "billing")).toMatchObject({ target: { kind: "extension", card: "billing" }, conversationId: "conv-a" });
    expect(mounts.resolve(laptop.token, "laptop")).toMatchObject({ target: { kind: "device", id: "laptop" }, conversationId: "conv-a" });
    expect(mounts.resolve(laptop.token, "billing")).toEqual({ refused: "unleased" });
    expect(mounts.resolve(billing.token, "laptop")).toEqual({ refused: "unleased" });
    first.release();
    expect(mounts.resolve(billing.token, "billing")).toEqual({ refused: "unknown" });
    expect(mounts.resolve(laptop.token, "laptop")).toMatchObject({ target: { kind: "device", id: "laptop" } });
    // The conversation's next turn mints afresh: the earlier turn's bearer is not reused.
    const third = mounts.lease("conv-a").open({ name: "billing", target: { kind: "extension", extension: "acme", card: "billing", path: "mcp" } });
    expect([billing.token, laptop.token]).not.toContain(third.token);
});

test("a warm session's turn that starts while another holds the conversation's bearer gets its own", () => {
    const mounts = mountsAt();
    const first = mounts.lease("conv-a", { warmSession: true });
    const shared = first.open({ name: "billing", target: { kind: "extension", extension: "acme", card: "billing", path: "mcp" } });
    const concurrent = mounts.lease("conv-a", { warmSession: true });
    const own = concurrent.open({ name: "laptop", target: { kind: "device", id: "laptop" } });
    expect(own.token).not.toBe(shared.token);
    expect(mounts.resolve(own.token, "billing")).toEqual({ refused: "unleased" });
    expect(mounts.resolve(shared.token, "laptop")).toEqual({ refused: "unleased" });
    concurrent.release();
    expect(mounts.resolve(own.token, "laptop")).toEqual({ refused: "unknown" });
    first.release();
    // Free again: the next warm turn takes the conversation's bearer back.
    const next = mounts.lease("conv-a", { warmSession: true }).open({ name: "laptop", target: { kind: "device", id: "laptop" } });
    expect(next.token).toBe(shared.token);
});

test("a bearer reaches nothing another conversation mounted, and a forged or absent one is unknown", () => {
    const mounts = mountsAt();
    const a = mounts.lease("conv-a").open({ name: "billing", target: { kind: "extension", extension: "acme", card: "billing", path: "mcp" } });
    const b = mounts.lease("conv-b").open({ name: "payroll", target: { kind: "extension", extension: "acme", card: "payroll", path: "mcp" } });
    expect(a.token).not.toBe(b.token);
    expect(mounts.resolve(b.token, "billing")).toEqual({ refused: "unleased" });
    expect(mounts.resolve(a.token, "payroll")).toEqual({ refused: "unleased" });
    expect(mounts.resolve("forged", "billing")).toEqual({ refused: "unknown" });
    expect(mounts.resolve(undefined, "billing")).toEqual({ refused: "unknown" });
    expect(mounts.resolve("", "billing")).toEqual({ refused: "unknown" });
});

// A shell route to a device (device-door.routes.ts) asks whether the turn holds that machine: one card of the devices server.
test("the devices mount reaches each card it carries and no other, while its turn holds it", () => {
    const mounts = mountsAt();
    const lease = mounts.lease("conv-a");
    lease.open({ name: "devices", target: { kind: "devices", ids: ["rog", "omen"] } });
    expect(mounts.reaches("conv-a", { kind: "device", id: "omen" })).toBe(true);
    expect(mounts.reaches("conv-a", { kind: "device", id: "z440" })).toBe(false);
    expect(mounts.reaches("conv-a", { kind: "webext", id: "rog" })).toBe(false);
    expect(mounts.reaches("conv-b", { kind: "device", id: "rog" })).toBe(false);
    lease.release();
    expect(mounts.reaches("conv-a", { kind: "device", id: "rog" })).toBe(false);
});

test("a turn with no conversation has a bearer of its own, forgotten when it ends; a turn that mounts nothing mints none", () => {
    const mounts = mountsAt();
    const loose = mounts.lease();
    const { token } = loose.open({ name: "billing", target: { kind: "extension", extension: "acme", card: "billing", path: "mcp" } });
    const other = mounts.lease().open({ name: "billing", target: { kind: "extension", extension: "acme", card: "billing", path: "mcp" } });
    expect(other.token).not.toBe(token);
    loose.release();
    expect(mounts.resolve(token, "billing")).toEqual({ refused: "unknown" });
    // Nothing mounted: nothing minted, and the release is harmless.
    mounts.lease("conv-empty").release();
});

test("a turn's browser routers close with its lease, once, and a mount after the turn ended is closed at once", () => {
    const mounts = mountsAt();
    const lease = mounts.lease("conv-a");
    const web = echoServer();
    const routed = echoServer();
    lease.open({ name: "web", target: { kind: "browser", router: web } });
    const { token } = lease.open({ name: "browser", target: { kind: "browser", router: routed } });
    lease.release();
    lease.release();
    expect([web.closed(), routed.closed()]).toEqual([1, 1]);
    expect(mounts.resolve(token, "web")).toEqual({ refused: "unknown" });

    const late = echoServer();
    lease.open({ name: "web", target: { kind: "browser", router: late } });
    expect(late.closed()).toBe(1);
    expect(mounts.resolve(token, "web")).toEqual({ refused: "unknown" });
});

test("a lease nobody released is swept a day on, its routers closed; closeAll closes every one and forgets every bearer", () => {
    let clock = 1_000;
    const mounts = mountsAt(() => clock);
    const abandoned = echoServer();
    const { token } = mounts.lease("conv-a").open({ name: "web", target: { kind: "browser", router: abandoned } });
    clock += DAY_MS + 1;
    mounts.lease("conv-b");
    expect(abandoned.closed()).toBe(1);
    // Its conversation's bearer went with it: nothing had used it for a day.
    expect(mounts.resolve(token, "web")).toEqual({ refused: "unknown" });

    const live = echoServer();
    const held = mounts.lease("conv-c").open({ name: "web", target: { kind: "browser", router: live } });
    mounts.closeAll();
    expect(live.closed()).toBe(1);
    expect(mounts.resolve(held.token, "web")).toEqual({ refused: "unknown" });
});

// ---- the door -------------------------------------------------------------------------------------------------------

const doorFor = () => {
    const mounts = mountsAt();
    const extension = jest.fn(async () => new Response("forwarded", { status: 200 }));
    const device = jest.fn(async (_target: { readonly id: string }, message: RpcMessage) => ({ jsonrpc: "2.0" as const, id: message.id ?? null, result: { device: true } }));
    const tools = jest.fn(async (_target: { readonly extension: string; readonly card?: string }, message: RpcMessage) => ({
        jsonrpc: "2.0" as const,
        id: message.id ?? null,
        result: { tools: [] },
    }));
    const route = createTurnMountRoute(
        mounts,
        unstubbed<MountEndpoints>("endpoints", {
            browser: (target, message, call) => target.router.handle(message, call.signal),
            daemon: daemonEndpoint,
            device,
            tools,
            extension,
        }),
    );
    const app = new Hono<AppEnv>().all("/mcp/:mount", route);
    const send = (name: string, token: string | undefined, init: { method?: string; body?: unknown } = {}) =>
        app.request(`/mcp/${name}`, {
            method: init.method ?? "POST",
            headers: { ...(token === undefined ? {} : { authorization: `Bearer ${token}` }), "content-type": "application/json" },
            ...(init.body === undefined ? {} : { body: typeof init.body === "string" ? init.body : JSON.stringify(init.body) }),
        });
    return { mounts, send, extension, device, tools };
};

test("the door answers a mounted server's messages as JSON, a notification with 202 and a batch as a batch", async () => {
    const { mounts, send } = doorFor();
    const { token } = mounts.lease("conv-a").open({ name: "web", target: { kind: "browser", router: echoServer() } });
    const listed = await send("web", token, { body: { jsonrpc: "2.0", id: 1, method: "tools/list" } });
    expect({ status: listed.status, body: await listed.json() }).toEqual({ status: 200, body: { jsonrpc: "2.0", id: 1, result: { echoed: "tools/list" } } });
    expect((await send("web", token, { body: { jsonrpc: "2.0", method: "notifications/initialized" } })).status).toBe(202);
    const batch = await send("web", token, {
        body: [
            { jsonrpc: "2.0", id: 2, method: "ping" },
            { jsonrpc: "2.0", method: "notifications/initialized" },
        ],
    });
    expect(await batch.json()).toEqual([{ jsonrpc: "2.0", id: 2, result: { echoed: "ping" } }]);
    const garbled = await send("web", token, { body: "{not json" });
    expect({ status: garbled.status, body: await garbled.json() }).toEqual({
        status: 400,
        body: { jsonrpc: "2.0", id: null, error: { code: -32700, message: "invalid json" } },
    });
});

test("there is no server-initiated stream to open, and a client hanging up leaves the mount standing", async () => {
    const { mounts, send } = doorFor();
    const { token } = mounts.lease("conv-a").open({ name: "web", target: { kind: "browser", router: echoServer() } });
    expect((await send("web", token, { method: "GET" })).status).toBe(405);
    expect((await send("web", token, { method: "DELETE" })).status).toBe(204);
    expect((await send("web", token, { body: { jsonrpc: "2.0", id: 3, method: "ping" } })).status).toBe(200);
});

test("the door hands a peer its message with the conversation the bearer belongs to", async () => {
    const { mounts, send, device } = doorFor();
    const { token } = mounts.lease("conv-a").open({ name: "laptop", target: { kind: "device", id: "laptop" } });
    const answer = await send("laptop", token, { body: { jsonrpc: "2.0", id: 4, method: "tools/call" } });
    expect(await answer.json()).toEqual({ jsonrpc: "2.0", id: 4, result: { device: true } });
    expect(device).toHaveBeenCalledWith(
        { kind: "device", id: "laptop" },
        { jsonrpc: "2.0", id: 4, method: "tools/call" },
        expect.objectContaining({ name: "laptop", conversationId: "conv-a" }),
    );
});

// Cursor's client gives up at 60 s and cannot be told longer: the lease says so, and a peer is handed it with each call
// to fit what it does to it (browser/webext-client-ceiling.ts).
test("the door hands a peer the turn's client ceiling, when its runtime has one", async () => {
    const { mounts, send, device } = doorFor();
    const { token } = mounts.lease("conv-a", { clientCeilingMs: 60_000 }).open({ name: "laptop", target: { kind: "device", id: "laptop" } });
    await send("laptop", token, { body: { jsonrpc: "2.0", id: 5, method: "tools/call" } });
    expect(device).toHaveBeenCalledWith({ kind: "device", id: "laptop" }, expect.anything(), expect.objectContaining({ clientCeilingMs: 60_000 }));
});

// A contact's server answers in this process like the daemon's own, and none of theirs wraps it in a hold: ten minutes of
// its run_command read as a silent turn to a loop with a 120 s limit (2026-12-23).
test("a call to a server of this process holds the turn's watchdog while it runs, and a listing does not", async () => {
    const { mounts, send } = doorFor();
    const lease = mounts.lease("conv-a");
    let held = 0;
    lease.holdWith(() => {
        held += 1;
        return () => {
            held -= 1;
        };
    });
    const during: number[] = [];
    const server: InProcessServer = {
        handle: async (message) => {
            during.push(held);
            return { jsonrpc: "2.0", id: message.id ?? null, result: {} };
        },
        close: () => undefined,
    };
    const { token } = lease.open({ name: "ops", target: { kind: "daemon", server } });
    await send("ops", token, { body: { jsonrpc: "2.0", id: 1, method: "tools/list" } });
    await send("ops", token, { body: { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "run_command", arguments: {} } } });
    expect({ during, after: held }).toEqual({ during: [0, 1], after: 0 });
});

test("an extension's host-served tools are answered message by message, with the card the turn mounted", async () => {
    const { mounts, send, tools } = doorFor();
    const { token } = mounts.lease("conv-a").open({ name: "billing", target: { kind: "tools", extension: "acme", card: "billing" } });
    const listed = await send("billing", token, { body: { jsonrpc: "2.0", id: 5, method: "tools/list" } });
    expect(await listed.json()).toEqual({ jsonrpc: "2.0", id: 5, result: { tools: [] } });
    expect((await send("billing", token, { method: "GET" })).status).toBe(405);
    expect(tools).toHaveBeenCalledWith(
        { kind: "tools", extension: "acme", card: "billing" },
        { jsonrpc: "2.0", id: 5, method: "tools/list" },
        expect.objectContaining({ name: "billing", conversationId: "conv-a" }),
    );
});

test("a bearer cannot reach another conversation's mount, a card its turn was not granted, or anything once its turn ends", async () => {
    const { mounts, send, extension } = doorFor();
    const turnA = mounts.lease("conv-a");
    const a = turnA.open({ name: "billing", target: { kind: "extension", extension: "acme", card: "billing", path: "mcp" } });
    const b = mounts.lease("conv-b").open({ name: "payroll", target: { kind: "extension", extension: "acme", card: "payroll", path: "mcp" } });
    const ping = { body: { jsonrpc: "2.0", id: 1, method: "ping" } };

    expect((await send("billing", "forged", ping)).status).toBe(401);
    expect((await send("billing", undefined, ping)).status).toBe(401);
    // Conversation B's live bearer, naming conversation A's card.
    expect((await send("billing", b.token, ping)).status).toBe(403);
    // Conversation A's own bearer, naming a card its turn was not granted.
    expect((await send("payroll", a.token, ping)).status).toBe(403);
    expect(extension).not.toHaveBeenCalled();

    expect((await send("billing", a.token, ping)).status).toBe(200);
    expect(extension).toHaveBeenCalledTimes(1);
    turnA.release();
    // The turn's bearer went with it.
    expect((await send("billing", a.token, ping)).status).toBe(401);
    expect(extension).toHaveBeenCalledTimes(1);
});

test("two turns of one conversation at once: turn B's bearer is refused a mount only turn A holds", async () => {
    const { mounts, send, extension, device } = doorFor();
    const turnA = mounts.lease("conv-a");
    const a = turnA.open({ name: "billing", target: { kind: "extension", extension: "acme", card: "billing", path: "mcp" } });
    const turnB = mounts.lease("conv-a");
    const b = turnB.open({ name: "laptop", target: { kind: "device", id: "laptop" } });
    const ping = { body: { jsonrpc: "2.0", id: 1, method: "ping" } };

    expect((await send("billing", b.token, ping)).status).toBe(403);
    expect((await send("laptop", a.token, ping)).status).toBe(403);
    expect(extension).not.toHaveBeenCalled();
    expect(device).not.toHaveBeenCalled();
    expect((await send("billing", a.token, ping)).status).toBe(200);
    expect((await send("laptop", b.token, ping)).status).toBe(200);
    turnA.release();
    turnB.release();
});

test("a warm session's bearer is known between its turns and reaches nothing then", async () => {
    const { mounts, send, extension } = doorFor();
    const turn = mounts.lease("conv-a", { warmSession: true });
    const { token } = turn.open({ name: "billing", target: { kind: "extension", extension: "acme", card: "billing", path: "mcp" } });
    turn.release();
    expect((await send("billing", token, { body: { jsonrpc: "2.0", id: 1, method: "ping" } })).status).toBe(403);
    expect(extension).not.toHaveBeenCalled();
});

test("a conversation reaches a device only while one of its live turns mounts it", () => {
    const mounts = mountsAt();
    const turn = mounts.lease("conv-a");
    turn.open({ name: "rog", target: { kind: "device", id: "rog" } });
    expect(mounts.reaches("conv-a", { kind: "device", id: "rog" })).toBe(true);
    // Another conversation, another computer, or the same name as another kind of peer reaches nothing.
    expect(mounts.reaches("conv-b", { kind: "device", id: "rog" })).toBe(false);
    expect(mounts.reaches("conv-a", { kind: "device", id: "omen" })).toBe(false);
    expect(mounts.reaches("conv-a", { kind: "phone", id: "rog" })).toBe(false);
    turn.release();
    expect(mounts.reaches("conv-a", { kind: "device", id: "rog" })).toBe(false);
});

// 2026-10-25: only Claude, Pi and Cursor masked what a tool answered, so a script the code server ran could print a
// resolved secret straight to a Codex, OpenCode, ACP or Muse model. The door is where every mounted call's result passes.
test("the door masks what a mounted tool answered, for every target, and leaves other messages alone", async () => {
    const mounts = mountsAt();
    const leak = { content: [{ type: "text", text: "token=s3cr3t-value" }] };
    const daemon = { handle: async (message: RpcMessage) => ({ jsonrpc: "2.0" as const, id: message.id ?? null, result: leak }), close: () => undefined };
    const route = createTurnMountRoute(
        mounts,
        unstubbed<MountEndpoints>("endpoints", { daemon: (target, message, call) => target.server.handle(message, call.signal) }),
        undefined,
        async (result) => JSON.parse(JSON.stringify(result).replaceAll("s3cr3t-value", "<masked:api>")),
    );
    const app = new Hono<AppEnv>().all("/mcp/:mount", route);
    const { token } = mounts.lease("conv-a").open({ name: "code", target: { kind: "daemon", server: daemon } });
    const send = async (body: unknown) =>
        (await app.request("/mcp/code", { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) })).json();
    expect(await send({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "run", arguments: {} } })).toEqual({
        jsonrpc: "2.0",
        id: 1,
        result: { content: [{ type: "text", text: "token=<masked:api>" }] },
    });
    // A listing is not a tool's answer, and passes as it came.
    expect(await send({ jsonrpc: "2.0", id: 2, method: "tools/list" })).toEqual({ jsonrpc: "2.0", id: 2, result: leak });
});
