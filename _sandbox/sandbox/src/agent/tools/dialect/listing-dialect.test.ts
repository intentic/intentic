import { grammarUnsafe } from "@intentic/sandbox-contract/protocol/tool-schemas/grammar-subset";
import { unstubbed } from "@intentic/testing";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../../../app-env.js";
import { createTurnMounts, type RpcMessage } from "../turn-mounts.js";
import { createTurnMountRoute, type MountEndpoints } from "../turn-mounts.routes.js";

// A turn on a local model's server is shown every tool listing the daemon serves it in the schema that server's grammar
// converter reads (2026-12-04: one closed tuple, `items: false`, failed a turn's whole request with "JSON schema
// conversion failed: Unrecognized schema: false"). The door answers in the dialect the turn's lease holds.

// A tool as zod publishes it: a closed tuple, which llama.cpp refuses.
const published = z.toJSONSchema(z.object({ point: z.tuple([z.number(), z.number()]) }), { io: "input" });
// As a server in this process builds it: a field it has nothing for is there, set to undefined.
const LISTING = { tools: [{ name: "move", title: undefined, description: "Move.", inputSchema: published }] };
const SAFE = {
    type: "object",
    properties: { point: { type: "array", items: { type: "number" }, minItems: 2, maxItems: 2 } },
    required: ["point"],
};

const Listed = z.object({ result: z.object({ tools: z.array(z.object({ name: z.string(), inputSchema: z.json() })) }) });
const schemaOf = (answer: unknown): z.core.util.JSONType | undefined => Listed.parse(answer).result.tools[0]?.inputSchema;

const doorFor = (forwarded: () => Response = () => Response.json({ jsonrpc: "2.0", id: 1, result: LISTING })) => {
    const mounts = createTurnMounts({ baseUrl: () => "http://127.0.0.1:8787/mcp" });
    const answer = async (message: RpcMessage): Promise<RpcMessage> => ({
        jsonrpc: "2.0",
        id: message.id ?? null,
        result: message.method === "tools/list" ? LISTING : { content: [{ type: "text", text: JSON.stringify(LISTING) }], tools: "none" },
    });
    const noted: unknown[] = [];
    const route = createTurnMountRoute(
        mounts,
        unstubbed<MountEndpoints>("endpoints", {
            daemon: (target, message, call) => target.server.handle(message, call.signal),
            device: async (_target, message) => answer(message),
            tools: async (_target, message) => answer(message),
            extension: async () => forwarded(),
            remote: async () => forwarded(),
        }),
        undefined,
        undefined,
        (listing) => noted.push(listing),
    );
    const app = new Hono<AppEnv>().all("/mcp/:mount", route);
    const send = (name: string, token: string, body: unknown, method = "POST") =>
        app.request(`/mcp/${name}`, {
            method,
            headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
            ...(method === "POST" ? { body: JSON.stringify(body) } : undefined),
        });
    const turn = (conversationId: string) => {
        const lease = mounts.lease(conversationId);
        const daemon = { handle: answer, close: () => undefined };
        lease.open({ name: "code", target: { kind: "daemon", server: daemon } });
        lease.open({ name: "laptop", target: { kind: "device", id: "laptop" } });
        lease.open({ name: "billing", target: { kind: "tools", extension: "acme" } });
        lease.open({ name: "search", target: { kind: "extension", extension: "acme", path: "mcp" } });
        return lease.open({ name: "linear", target: { kind: "remote", capability: "linear" } }).token ?? "";
    };
    return { mounts, send, turn, noted };
};

const LIST = { jsonrpc: "2.0", id: 1, method: "tools/list" };

test("the tuple this was built for is outside what llama.cpp reads, and its projection is inside", () => {
    expect(grammarUnsafe(z.json().parse(published))).not.toEqual([]);
    expect(grammarUnsafe(SAFE)).toEqual([]);
});

test("a turn on a local model is listed every server's tools in the schema its converter reads", async () => {
    const { mounts, send, turn } = doorFor();
    mounts.listIn("conv-local", "grammar-safe");
    const token = turn("conv-local");
    for (const server of ["code", "laptop", "billing", "search", "linear"]) {
        expect([server, schemaOf(await (await send(server, token, LIST)).json())]).toEqual([server, SAFE]);
    }
});

test("every other turn is listed them as published, untouched", async () => {
    const { send, turn } = doorFor();
    const token = turn("conv-hosted");
    for (const server of ["code", "laptop", "billing", "search", "linear"]) {
        expect([server, schemaOf(await (await send(server, token, LIST)).json())]).toEqual([server, z.json().parse(published)]);
    }
});

test("only a listing is rewritten: a tool's answer passes as it came", async () => {
    const { mounts, send, turn } = doorFor();
    mounts.listIn("conv-local", "grammar-safe");
    const token = turn("conv-local");
    const called = await (await send("code", token, { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "move", arguments: {} } })).json();
    expect(called).toEqual({ jsonrpc: "2.0", id: 2, result: { content: [{ type: "text", text: JSON.stringify(LISTING) }], tools: "none" } });
});

test("the listing put on record is the one the turn was shown", async () => {
    const { mounts, send, turn, noted } = doorFor();
    mounts.listIn("conv-local", "grammar-safe");
    await send("code", turn("conv-local"), LIST);
    expect(JSON.stringify(noted)).toContain('"maxItems":2');
    expect(JSON.stringify(noted)).not.toContain('"items":false');
});

test("a lease keeps the dialect that stood when it was taken, and a conversation moved back to a hosted model lists as published", async () => {
    const { mounts, send, turn } = doorFor();
    mounts.listIn("conv-a", "grammar-safe");
    const local = turn("conv-a");
    mounts.listIn("conv-a", "as-is");
    const hosted = turn("conv-a");
    expect(schemaOf(await (await send("code", local, LIST)).json())).toEqual(SAFE);
    expect(schemaOf(await (await send("code", hosted, LIST)).json())).toEqual(z.json().parse(published));
    // Another conversation never takes this one's.
    mounts.listIn("conv-b", "grammar-safe");
    expect(schemaOf(await (await send("code", turn("conv-c"), LIST)).json())).toEqual(z.json().parse(published));
});

test("a forwarded server's event stream is rewritten event by event, and still a stream", async () => {
    const events =
        `event: message\nid: 7\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: 1, result: LISTING })}\n\n` +
        `: keep-alive\n\n` +
        `data: ${JSON.stringify({ jsonrpc: "2.0", method: "notifications/progress", params: { progress: 1 } })}\n\n`;
    const { mounts, send, turn } = doorFor(
        () => new Response(events, { headers: { "content-type": "text/event-stream", "content-length": String(events.length) } }),
    );
    mounts.listIn("conv-local", "grammar-safe");
    const answered = await send("search", turn("conv-local"), LIST);
    expect(answered.headers.get("content-type")).toBe("text/event-stream");
    // The body's length changed, so the server's own is not repeated.
    expect(answered.headers.get("content-length")).toBeNull();
    const [first, ...rest] = (await answered.text()).split("\n\n");
    expect(first?.split("\n").slice(0, 2)).toEqual(["event: message", "id: 7"]);
    expect(schemaOf(JSON.parse(first?.split("\n")[2]?.slice(6) ?? "null"))).toEqual(SAFE);
    expect(rest.join("\n\n")).toBe(events.split("\n\n").slice(1).join("\n\n"));
});

test("what a forwarded server answers that is no listing goes as it came: a status, an error page, a stream the client opened", async () => {
    const page = () => new Response("<h1>502</h1>", { status: 502, headers: { "content-type": "text/html" } });
    const { mounts, send, turn } = doorFor(page);
    mounts.listIn("conv-local", "grammar-safe");
    const token = turn("conv-local");
    const failed = await send("linear", token, LIST);
    expect({ status: failed.status, body: await failed.text() }).toEqual({ status: 502, body: "<h1>502</h1>" });
    const opened = await send("linear", token, undefined, "GET");
    expect(await opened.text()).toBe("<h1>502</h1>");
});
