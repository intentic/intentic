import { Hono } from "hono";
import type { AppEnv } from "../../app-env.js";
import { answeringFetch } from "../../http/fetch.testing.js";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { createCacheBreakTracker } from "../gateway/cache-breaks.js";
import { createCacheHold } from "../gateway/cache-hold.js";
import { tokenDigest } from "../gateway/current-credential.js";
import type { CacheBreakRecord } from "../gateway/cache-watch.js";
import { createGatewayRoute } from "../gateway/gateway-route.js";
import { privacySliceFake } from "../privacy-slice.testing.js";

// The gateway watching the prompt cache: each Messages request read against the one before it in its stream, once it has
// been sent, and recorded with what its answer said it was charged for the cache. A token count is not a model call, and
// is never read.

const PERSON = "Jan Kowalski";

const answer = (read: number, written: number): Response =>
    new Response(
        `event: message_start\ndata: ${JSON.stringify({ type: "message_start", message: { id: "m", usage: { input_tokens: 4, cache_read_input_tokens: read, cache_creation_input_tokens: written } } })}\n\n` +
            'event: message_stop\ndata: {"type":"message_stop"}\n\n',
        { headers: { "content-type": "text/event-stream" } },
    );

const request = (turns: number, system = "You are a coding agent.") => ({
    model: "claude-opus-5",
    stream: true,
    metadata: { user_id: JSON.stringify({ device_id: "d", session_id: "s-1" }) },
    system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
    tools: [{ name: "Bash", description: "Run a command", input_schema: { type: "object", properties: {} } }],
    messages: [
        ...Array.from({ length: turns }, (_, at) => [
            { role: "user", content: [{ type: "text", text: `ask ${at} for ${PERSON}` }] },
            { role: "assistant", content: `answer ${at}` },
        ]).flat(),
        { role: "user", content: [{ type: "text", text: `ask ${turns} for ${PERSON}`, cache_control: { type: "ephemeral" } }] },
    ],
});

const harness = async () => {
    // Watching: the gateway stands in front of the runtime and forwards every request as it came.
    const fake = privacySliceFake({ policy: { mode: "watch" } });
    const records: CacheBreakRecord[] = [];
    let recorded: () => void = () => undefined;
    const app = new Hono<AppEnv>();
    let now = 0;
    // In the order the test sends: a model call, a token count, then two model calls.
    const counted = new Response('{"input_tokens":120}', { headers: { "content-type": "application/json" } });
    const charges = [answer(0, 9_000), counted, answer(9_000, 400), answer(0, 9_600)];
    app.all(
        "/privacy/gateway/:session/*",
        createGatewayRoute({
            shield: fake.privacyShield,
            warn: () => undefined,
            fetch: answeringFetch(() => charges.shift() ?? new Response("{}", { headers: { "content-type": "application/json" } })),
            cacheBreaks: {
                tracker: createCacheBreakTracker(),
                record: (entry) => {
                    records.push(entry);
                    recorded();
                },
            },
            now: () => now,
        }),
    );
    const base = await fake.privacyShield.baseUrlFor({ provider: "claude", upstream: "https://api.anthropic.com", conversationId: "c-1" });
    const send = async (path: string, body: unknown, at: number): Promise<void> => {
        now = at;
        const settled = new Promise<void>((resolve) => {
            recorded = resolve;
        });
        const response = await app.request(`${new URL(base ?? "http://127.0.0.1:9/none").pathname}${path}`, {
            method: "POST",
            headers: { "content-type": "application/json", "x-claude-code-session-id": "s-1" },
            body: JSON.stringify(body),
        });
        await response.text();
        if (path === "/v1/messages") {
            await settled;
        }
    };
    return { records, send };
};

test("each model request is recorded with its class, the block that broke, and what its answer was charged", async () => {
    const { records, send } = await harness();
    await send("/v1/messages", request(1), 1_000);
    await send("/v1/messages/count_tokens", request(2), 2_000);
    await send("/v1/messages", request(2), 3_000);
    await send("/v1/messages", request(3, "You are a coding agent. Connected right now: rog."), 4_000);

    expect(records).toEqual([
        { at: 1_000, conversationId: "c-1", status: 200, usage: { read: 0, written: 9_000, input: 4 }, reading: { class: "new", lane: "main", model: "claude-opus-5", blocks: 6, shared: 0 } },
        {
            at: 3_000,
            conversationId: "c-1",
            status: 200,
            usage: { read: 9_000, written: 400, input: 4 },
            reading: { class: "extends", lane: "main", model: "claude-opus-5", blocks: 8, shared: 6, gapMs: 2_000, ttlMs: 300_000 },
        },
        {
            at: 4_000,
            conversationId: "c-1",
            status: 200,
            usage: { read: 0, written: 9_600, input: 4 },
            reading: {
                class: "mutated",
                lane: "main",
                model: "claude-opus-5",
                blocks: 10,
                shared: 1,
                gapMs: 1_000,
                ttlMs: 300_000,
                site: { kind: "system", index: 0 },
                dropped: 7,
            },
        },
    ]);
    expect(JSON.stringify(records)).not.toContain(PERSON);
});

// A child's turn waiting for room to run its tests asks nothing for minutes, and its five-minute cache ends (2026-12-25):
// the gateway reads that cache again with the turn's own last request, under the account's token of that moment.
test("a running turn's last request goes again before its cache expires, asking for no answer, and the next one still finds the cache", async () => {
    jest.useFakeTimers({ now: 0 });
    try {
        const fake = privacySliceFake({ policy: { mode: "off" } });
        const records: CacheBreakRecord[] = [];
        const sent: { readonly token: string | null; readonly body: { readonly max_tokens: number; readonly stream: boolean } }[] = [];
        const tokens = ["T2", "T3", "T3"];
        const app = new Hono<AppEnv>();
        app.all(
            "/privacy/gateway/:session/*",
            createGatewayRoute({
                shield: fake.privacyShield,
                warn: () => undefined,
                // SAFETY: only ever called as a function, the way the gateway sends; fetch's static extras are never read off it.
                fetch: (async (_url: string, init: RequestInit) => {
                    // SAFETY: the bodies this test sends, or the gateway's refresh of one.
                    const body = JSON.parse(new TextDecoder().decode(init.body as Uint8Array)) as (typeof sent)[number]["body"];
                    sent.push({ token: new Headers(init.headers).get("authorization"), body: { max_tokens: body.max_tokens, stream: body.stream } });
                    return body.max_tokens === 0
                        ? Response.json({ content: [], usage: { input_tokens: 4, cache_read_input_tokens: 9_000, cache_creation_input_tokens: 0 } })
                        : answer(0, 9_000);
                }) as unknown as typeof fetch,
                credentials: { held: () => true, sent: () => undefined, current: async () => tokens.shift(), replace: async () => undefined },
                cacheBreaks: { tracker: createCacheBreakTracker(), record: (entry) => void records.push(entry) },
                cacheHold: createCacheHold({ working: (conversationId, run) => conversationId === "sub-a" && run === "run-1", refreshed: () => undefined, ended: () => undefined }),
            }),
        );
        const relay = { account: "acct", held: tokenDigest("T1") };
        const base = await fake.privacyShield.gatewayUrl({ provider: "claude", upstream: "https://api.anthropic.com", conversationId: "sub-a", relay, run: "run-1" });
        const ask = async (turns: number, header: Record<string, string> = {}): Promise<void> => {
            const response = await app.request(`${new URL(base).pathname}/v1/messages`, {
                method: "POST",
                headers: { "content-type": "application/json", authorization: "Bearer T1", "x-claude-code-session-id": "s-1", ...header },
                body: JSON.stringify({ ...request(turns), max_tokens: 32_000 }),
            });
            await response.text();
        };
        await ask(1);
        await advanceTimersByTimeAsync(4 * 60_000);
        await advanceTimersByTimeAsync(2 * 60_000);
        await ask(2);
        await advanceTimersByTimeAsync(1_000);

        expect(sent).toEqual([
            { token: "Bearer T2", body: { max_tokens: 32_000, stream: true } },
            { token: "Bearer T3", body: { max_tokens: 0, stream: false } },
            { token: "Bearer T3", body: { max_tokens: 32_000, stream: true } },
        ]);
        expect(records.map(({ at, reading }) => [at, reading.lane, reading.class, reading.gapMs])).toEqual([
            [0, "main", "new", undefined],
            [240_000, "keep-warm", "extends", 240_000],
            [360_000, "main", "extends", 120_000],
        ]);

        // An in-process helper's request says nothing of whether it was its last, and holds nothing.
        await ask(3, { "x-claude-code-agent-id": "helper-1" });
        await advanceTimersByTimeAsync(3 * 60_000);
        expect(sent).toHaveLength(4);
    } finally {
        jest.useRealTimers();
    }
});
