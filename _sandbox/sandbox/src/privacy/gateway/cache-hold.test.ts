import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { type CacheRefresh, createCacheHold, type HeldRequest, MAX_REFRESHES, refreshOf } from "./cache-hold.js";

const MINUTE = 60_000;

const request = (over: Record<string, unknown> = {}, ttl?: "1h"): Uint8Array<ArrayBuffer> =>
    new TextEncoder().encode(
        JSON.stringify({
            model: "claude-opus-5-6",
            max_tokens: 64_000,
            system: [{ type: "text", text: 'It writes "ttl":"1h" and "stream":true in its own words.', cache_control: { type: "ephemeral", ...(ttl === undefined ? {} : { ttl }) } }],
            messages: [{ role: "user", content: "go on" }],
            thinking: { type: "adaptive" },
            output_config: { effort: "high" },
            stream: true,
            ...over,
        }),
    );

const parsed = (bytes: Uint8Array): unknown => JSON.parse(new TextDecoder().decode(bytes));

test("a refresh is the request as it went, with no answer asked for", () => {
    const refresh = refreshOf(request());
    expect(refresh?.model).toBe("claude-opus-5-6");
    // SAFETY: the bytes are the fixture's own object, two of its fields changed.
    expect(parsed(refresh?.body ?? new Uint8Array())).toEqual({ ...(parsed(request()) as object), max_tokens: 0, stream: false });
});

// Each is refused by the API at `max_tokens: 0` (docs, Prompt caching, Pre-warming the cache, Limitations).
test.each([
    ["thinks with a budget", { thinking: { type: "enabled", budget_tokens: 4_000 } }],
    ["must call a tool", { tool_choice: { type: "any" } }],
    ["must call one tool", { tool_choice: { type: "tool", name: "Bash" } }],
    ["must answer in a format", { output_config: { format: { type: "json_schema" } } }],
])("a request that %s has no refresh", (_case, over) => {
    expect(refreshOf(request(over))).toBeUndefined();
});

const answered = (read: number, written: number, status = 200): Response =>
    Response.json({ content: [], stop_reason: "max_tokens", usage: { input_tokens: 2, cache_read_input_tokens: read, cache_creation_input_tokens: written } }, { status });

const holding = (answers: (sent: number) => Response = () => answered(300_000, 0)) => {
    jest.useFakeTimers({ now: 0 });
    const state = { working: true, allowed: true };
    const sentAt: number[] = [];
    const refreshes: CacheRefresh[] = [];
    const ends: string[] = [];
    const hold = createCacheHold({
        working: () => state.working,
        refreshed: (refresh) => void refreshes.push(refresh),
        ended: (_conversationId, why) => void ends.push(why),
    });
    const ask = (over: Partial<HeldRequest> = {}): void =>
        hold.sent({
            conversationId: "sub-a",
            run: "run-1",
            account: "acct",
            body: request(),
            at: Date.now(),
            send: async () => {
                sentAt.push(Date.now() / MINUTE);
                return answers(sentAt.length);
            },
            allowed: async () => state.allowed,
            ...over,
        });
    return { state, sentAt, refreshes, ends, ask };
};

afterEach(() => {
    jest.useRealTimers();
});

test("a turn that asks nothing more has its cache read again before each expiry, a bounded number of times", async () => {
    const at = holding();
    at.ask();
    await advanceTimersByTimeAsync(3 * MINUTE);
    expect(at.sentAt).toEqual([]);
    await advanceTimersByTimeAsync(60 * MINUTE);
    expect(at.sentAt).toEqual([4, 8, 12, 16, 20]);
    expect(at.sentAt).toHaveLength(MAX_REFRESHES);
    expect(at.refreshes[0]).toEqual({ conversationId: "sub-a", account: "acct", model: "claude-opus-5-6", read: 300_000, written: 0, input: 2 });
    expect(at.ends).toEqual([]);
});

test("a turn that goes on asking is never refreshed, and each request starts the clock again", async () => {
    const at = holding();
    for (let asks = 0; asks < 5; asks += 1) {
        at.ask();
        await advanceTimersByTimeAsync(3 * MINUTE);
    }
    expect(at.sentAt).toEqual([]);
    await advanceTimersByTimeAsync(MINUTE);
    expect(at.sentAt).toEqual([16]);
});

test.each([
    ["its turn is over", { working: false }],
    ["the privacy policy changed since", { allowed: false }],
])("nothing is sent once %s", async (_case, changed) => {
    const at = holding();
    at.ask();
    Object.assign(at.state, changed);
    await advanceTimersByTimeAsync(30 * MINUTE);
    expect([at.sentAt, at.refreshes, at.ends]).toEqual([[], [], []]);
});

test("a cache written for an hour is not held: the turn's own requests outlast it", async () => {
    const at = holding();
    at.ask({ body: request({}, "1h") });
    await advanceTimersByTimeAsync(30 * MINUTE);
    expect(at.sentAt).toEqual([]);
});

test.each([
    ["refused", answered(0, 0, 400), 0, /answered 400/u],
    ["found the cache gone", answered(0, 300_000), 1, /already cold/u],
])("a refresh that was %s is the last, and says so", async (_case, answer, billed, why) => {
    const at = holding(() => answer);
    at.ask();
    await advanceTimersByTimeAsync(30 * MINUTE);
    expect(at.sentAt).toEqual([4]);
    expect(at.refreshes).toHaveLength(billed);
    expect(at.ends).toEqual([expect.stringMatching(why)]);
});
