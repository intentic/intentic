import { unstubbed } from "@intentic/testing";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { createSseParser, type SseEvent } from "@intentic/sandbox-contract/protocol/sse";
import { Hono } from "hono";
import type { AppEnv } from "../../../app-env.js";
import { createTurnMounts, type RpcMessage } from "../turn-mounts.js";
import { createTurnMountRoute, type MountCall, type MountEndpoints } from "../turn-mounts.routes.js";

// 2026-12-22 (a-x-live-mxyxw1xhx): x-live's four-minute watch of a page, run through the browser server by a Devin turn, was
// dropped by Devin's MCP client at 120 s, sent again, dropped again, and reported as "Failed to connect to MCP server
// 'browser'". The client drops an exchange by its age whatever is said on it, and comes back for one that named an event.

const LIMIT_MS = 120_000;

type Tool = (message: RpcMessage, call: MountCall) => Promise<RpcMessage>;

const after =
    (ms: number): Tool =>
    async (message) => {
        await new Promise((resolve) => setTimeout(resolve, ms));
        return { jsonrpc: "2.0", id: message.id ?? null, result: { content: [{ type: "text", text: "watched" }] } };
    };

const doorTo = (tool: Tool, options: { readonly exchangeLimitMs?: number } = { exchangeLimitMs: LIMIT_MS }) => {
    const mounts = createTurnMounts({ baseUrl: () => "http://127.0.0.1:8787/mcp" });
    const device = jest.fn(async (_target: { readonly id: string }, message: RpcMessage, call: MountCall) => tool(message, call));
    const app = new Hono<AppEnv>().all("/mcp/:mount", createTurnMountRoute(mounts, unstubbed<MountEndpoints>("endpoints", { device })));
    const lease = mounts.lease("conv-a", options);
    const { token = "" } = lease.open({ name: "laptop", target: { kind: "device", id: "laptop" } });
    lease.open({ name: "omen", target: { kind: "device", id: "omen" } });
    const other = mounts.lease("conv-b", options).open({ name: "laptop", target: { kind: "device", id: "laptop" } });
    const headers = { accept: "text/event-stream, application/json", "content-type": "application/json" };
    return {
        device,
        otherToken: other.token ?? "",
        call: (init: { readonly accept?: string; readonly signal?: AbortSignal } = {}) =>
            app.request("/mcp/laptop", {
                method: "POST",
                headers: { ...headers, authorization: `Bearer ${token}`, ...(init.accept === undefined ? {} : { accept: init.accept }) },
                body: JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "run_command", arguments: {} } }),
                ...(init.signal === undefined ? {} : { signal: init.signal }),
            }),
        comeBack: (eventId: string, as: { readonly token?: string; readonly mount?: string } = {}) =>
            app.request(`/mcp/${as.mount ?? "laptop"}`, {
                headers: { ...headers, authorization: `Bearer ${as.token ?? token}`, "last-event-id": eventId },
            }),
    };
};

// One exchange as the client reads it: its events so far, and whether the door has ended it.
const read = (response: Response) => {
    const events: SseEvent[] = [];
    const state = { ended: false };
    const reader = (response.body ?? new ReadableStream<Uint8Array>()).getReader();
    const parser = createSseParser((event) => events.push(event));
    const decoder = new TextDecoder();
    void (async () => {
        for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
            parser.feed(decoder.decode(chunk.value, { stream: true }));
        }
        state.ended = true;
    })();
    return {
        events,
        state,
        eventId: () => events.find((event) => event.id !== undefined)?.id ?? "",
        answers: () => events.flatMap((event) => (event.data === undefined || event.data === "" ? [] : [JSON.parse(event.data) as RpcMessage])),
        drop: () => reader.cancel(),
    };
};

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

test("a four-minute call reaches a client that drops every exchange at 120 s, and its tool runs once", async () => {
    const door = doorTo(after(240_000));
    let asked = door.call();
    let waited = 0;
    let exchanges = 0;
    let stream: ReturnType<typeof read> | undefined;
    const pass = async (ms: number): Promise<void> => {
        await advanceTimersByTimeAsync(ms);
        waited += ms;
    };
    while ((stream?.answers().length ?? 0) === 0 && exchanges < 10) {
        exchanges += 1;
        const opened = waited;
        await pass(10_000);
        stream = read(await asked);
        while (!stream.state.ended) {
            await pass(5_000);
            expect(waited - opened).toBeLessThan(LIMIT_MS);
        }
        asked = door.comeBack(stream.eventId());
    }
    expect(stream?.answers()).toEqual([{ jsonrpc: "2.0", id: 7, result: { content: [{ type: "text", text: "watched" }] } }]);
    expect(waited).toBeGreaterThanOrEqual(240_000);
    expect(exchanges).toBeGreaterThan(1);
    expect(door.device).toHaveBeenCalledTimes(1);
    // Told: nothing is left to come back for.
    expect((await door.comeBack(stream?.eventId() ?? "")).status).toBe(405);
});

test("a call done soon is one JSON body, and so is a slow one for a client that takes no stream or drops no exchange", async () => {
    const isJson = async (asked: Response | Promise<Response>): Promise<void> => {
        const answer = await asked;
        expect(answer.headers.get("content-type")).toContain("application/json");
        expect(await answer.json()).toMatchObject({ id: 7, result: { content: [{ text: "watched" }] } });
    };
    const soon = doorTo(after(5_000)).call();
    const noStream = doorTo(after(180_000)).call({ accept: "application/json" });
    const noLimit = doorTo(after(180_000), {}).call();
    await advanceTimersByTimeAsync(180_000);
    await isJson(soon);
    await isJson(noStream);
    await isJson(noLimit);
});

test("an answer that comes while the client is between two exchanges waits for it", async () => {
    const door = doorTo(after(91_000));
    const asked = door.call();
    await advanceTimersByTimeAsync(10_000);
    const first = read(await asked);
    await advanceTimersByTimeAsync(80_000);
    expect(first.state.ended).toBe(true);
    expect(first.answers()).toEqual([]);
    await advanceTimersByTimeAsync(2_000);
    const second = read(await door.comeBack(first.eventId()));
    await advanceTimersByTimeAsync(0);
    expect(second.answers()).toMatchObject([{ id: 7, result: { content: [{ text: "watched" }] } }]);
});

// The call's own signal, and what became of it.
const watched = () => {
    const seen: { signal: AbortSignal | undefined } = { signal: undefined };
    const tool: Tool = async (message, call) => {
        seen.signal = call.signal;
        return after(600_000)(message, call);
    };
    return { tool, stopped: () => seen.signal?.aborted };
};

test("a client that hangs up stops its call, before the stream opens and while it is open", async () => {
    const early = watched();
    const client = new AbortController();
    const unanswered = doorTo(early.tool).call({ signal: client.signal });
    await advanceTimersByTimeAsync(1_000);
    expect(early.stopped()).toBe(false);
    client.abort();
    expect(early.stopped()).toBe(true);
    void unanswered;

    const late = watched();
    const door = doorTo(late.tool);
    const asked = door.call();
    await advanceTimersByTimeAsync(10_000);
    const stream = read(await asked);
    await advanceTimersByTimeAsync(20_000);
    expect(late.stopped()).toBe(false);
    await stream.drop();
    await advanceTimersByTimeAsync(0);
    expect(late.stopped()).toBe(true);
    expect((await door.comeBack(stream.eventId())).status).toBe(405);
});

test("a client that does not come back has its call stopped half a minute later", async () => {
    const { tool, stopped } = watched();
    const asked = doorTo(tool).call();
    await advanceTimersByTimeAsync(10_000);
    const stream = read(await asked);
    await advanceTimersByTimeAsync(80_000);
    expect(stream.state.ended).toBe(true);
    await advanceTimersByTimeAsync(29_000);
    expect(stopped()).toBe(false);
    await advanceTimersByTimeAsync(1_000);
    expect(stopped()).toBe(true);
});

test("a call is picked up only at its own mount and with its own bearer", async () => {
    const door = doorTo(after(240_000));
    const asked = door.call();
    await advanceTimersByTimeAsync(10_000);
    const stream = read(await asked);
    await advanceTimersByTimeAsync(80_000);
    expect((await door.comeBack(stream.eventId(), { token: door.otherToken })).status).toBe(405);
    expect((await door.comeBack(stream.eventId(), { mount: "omen" })).status).toBe(405);
    expect((await door.comeBack("another-event")).status).toBe(405);
    expect((await door.comeBack(stream.eventId())).status).toBe(200);
});

test("a call that fails once its stream is open is answered as that request's error", async () => {
    const door = doorTo(async () => {
        await new Promise((resolve) => setTimeout(resolve, 30_000));
        throw new Error("the laptop went to sleep");
    });
    const asked = door.call();
    await advanceTimersByTimeAsync(10_000);
    const stream = read(await asked);
    await advanceTimersByTimeAsync(20_000);
    expect(stream.answers()).toEqual([{ jsonrpc: "2.0", id: 7, error: { code: -32603, message: "the laptop went to sleep" } }]);
});
