import { createCacheBreakTracker, type PrefixReading, sessionOfUserId, type StreamHints } from "./cache-breaks.js";
import type { Json, JsonObject } from "./protocols/walk.js";
import { opt } from "../../opt.js";

// The prompt-cache break detector, request against request: each class it names, the block a mutation names, and the
// streams it keeps apart. Bodies are shaped like Claude Code's: a billing line and two cached system blocks, the
// breakpoint on the newest message, and the session in `metadata.user_id`.

const MINUTE = 60_000;
// Text no reading or held value may carry.
const PRIVATE = "Jan Kowalski, PESEL 44051401458";

const breakpoint = (ttl?: "1h"): JsonObject => (ttl === undefined ? { type: "ephemeral" } : { type: "ephemeral", ttl });

interface Request {
    // Exchanges finished before this request: user message i and answer i each, then user message `turns`, which ends
    // the request and carries the breakpoint the harness moves to the newest message every turn.
    readonly turns: number;
    readonly model?: string;
    readonly session?: string;
    readonly tools?: readonly string[];
    readonly system?: readonly string[];
    // The newest message's text in place of user message `turns` (a fork's own question).
    readonly last?: string;
    // User message `index` rewritten.
    readonly rewrite?: { readonly index: number; readonly text: string };
    readonly ttl?: "1h";
    readonly thinking?: number;
    readonly billing?: string;
}

const userText = (request: Request, index: number): string =>
    request.rewrite?.index === index ? request.rewrite.text : index === request.turns && request.last !== undefined ? request.last : `ask ${index} of ${PRIVATE}`;

const body = (request: Request): JsonObject => {
    const { model = "claude-opus-5", session = "s-1", tools = ["Bash", "Read"], system = ["You are a coding agent.", `The user is ${PRIVATE}.`] } = request;
    const messages: Json[] = Array.from({ length: request.turns }, (_, index) => [
        { role: "user", content: [{ type: "text", text: userText(request, index) }] },
        { role: "assistant", content: [{ type: "text", text: `answer ${index}` }] },
    ]).flat();
    messages.push({ role: "user", content: [{ type: "text", text: userText(request, request.turns), cache_control: breakpoint(request.ttl) }] });
    return {
        model,
        max_tokens: 32_000,
        stream: true,
        metadata: { user_id: JSON.stringify({ device_id: "d", account_uuid: "a", session_id: session }) },
        tools: tools.map((name) => ({ name, description: `${name} for ${PRIVATE}`, input_schema: { type: "object", properties: {} } })),
        system: [
            { type: "text", text: `x-anthropic-billing-header: cc_version=2.1.332; cc_prev_msg=${request.billing ?? "msg_1"};` },
            ...system.map((text) => ({ type: "text", text, cache_control: breakpoint(request.ttl) })),
        ],
        ...opt("thinking", request.thinking === undefined ? undefined : { type: "enabled", budget_tokens: request.thinking }),
        messages,
    };
};

const sent = (json: Json): Uint8Array => new TextEncoder().encode(JSON.stringify(json));

// A tracker fed in order, one request a minute unless told otherwise.
const feed = () => {
    const tracker = createCacheBreakTracker();
    let at = 0;
    return {
        tracker,
        send: (json: JsonObject, hints: StreamHints = { conversationId: "c-1" }, after = MINUTE): PrefixReading => {
            at += after;
            const reading = tracker.observe(sent(json), hints, at);
            if (reading === undefined) {
                throw new Error("not read as a Messages request");
            }
            return reading;
        },
    };
};

// Blocks before the messages: the tools, the billing line and two system blocks, the settings.
const HEAD = 1 + 3 + 1;

describe("each class", () => {
    test("a conversation's first request is new", () => {
        const { send } = feed();
        expect(send(body({ turns: 0 }))).toEqual({ class: "new", lane: "main", model: "claude-opus-5", blocks: HEAD + 1, shared: 0 });
    });

    test("a request carrying the one before as its prefix extends it, though the harness moved its breakpoint", () => {
        const { send } = feed();
        send(body({ turns: 1 }));
        // The first request's last message held the breakpoint; in the second it is a plain message, and the newest holds it.
        expect(send(body({ turns: 2 }), undefined, 2 * MINUTE)).toEqual({
            class: "extends",
            lane: "main",
            model: "claude-opus-5",
            blocks: HEAD + 5,
            shared: HEAD + 3,
            gapMs: 2 * MINUTE,
            ttlMs: 5 * MINUTE,
        });
    });

    test("Claude Code's attribution line changes every request and is no change to the prefix", () => {
        const { send } = feed();
        send(body({ turns: 1, billing: "msg_1" }));
        expect(send(body({ turns: 2, billing: "msg_2" })).class).toBe("extends");
    });

    test("an intact prefix used again after its lifetime is expired; a one-hour breakpoint keeps it", () => {
        const fiveMinutes = feed();
        fiveMinutes.send(body({ turns: 1 }));
        expect(fiveMinutes.send(body({ turns: 2 }), undefined, 6 * MINUTE)).toMatchObject({ class: "expired", gapMs: 6 * MINUTE, ttlMs: 5 * MINUTE });

        const anHour = feed();
        anHour.send(body({ turns: 1, ttl: "1h" }));
        expect(anHour.send(body({ turns: 2, ttl: "1h" }), undefined, 6 * MINUTE)).toMatchObject({ class: "extends", ttlMs: 60 * MINUTE });
    });

    test("a tool added mid-conversation is a mutation at the tools, with both counts", () => {
        const { send } = feed();
        send(body({ turns: 1 }));
        expect(send(body({ turns: 2, tools: ["Bash", "Read", "mcp__devices__run_command"] }))).toEqual({
            class: "mutated",
            lane: "main",
            model: "claude-opus-5",
            blocks: HEAD + 5,
            shared: 0,
            gapMs: MINUTE,
            ttlMs: 5 * MINUTE,
            site: { kind: "tools" },
            dropped: HEAD + 3,
            tools: { before: 2, after: 3 },
        });
    });

    test("a system block that changed names its index, counting the attribution line", () => {
        const { send } = feed();
        send(body({ turns: 1 }));
        const reading = send(body({ turns: 2, system: ["You are a coding agent.", "Connected right now: rog."] }));
        expect(reading).toMatchObject({ class: "mutated", shared: 3, site: { kind: "system", index: 2 }, dropped: HEAD + 3 - 3 });
    });

    test("a thinking budget that changed is a mutation at the settings, after the system and before the messages", () => {
        const { send } = feed();
        send(body({ turns: 1, thinking: 8_000 }));
        expect(send(body({ turns: 2, thinking: 31_999 }))).toMatchObject({ class: "mutated", shared: HEAD - 1, site: { kind: "settings" } });
    });

    test("an earlier message rewritten names the message, its role and its kinds of content", () => {
        const { send } = feed();
        send(body({ turns: 3 }));
        expect(send(body({ turns: 4, rewrite: { index: 1, text: "a reminder moved into this message" } }))).toEqual({
            lane: "main",
            model: "claude-opus-5",
            blocks: HEAD + 9,
            gapMs: MINUTE,
            ttlMs: 5 * MINUTE,
            class: "mutated",
            shared: HEAD + 2,
            site: { kind: "message", index: 2, role: "user", types: ["text"] },
            // The earlier request held 7 messages; this one kept the first 2 of them.
            dropped: 5,
        });
    });

    test("a request that is the one before cut short (a rewind) is a mutation with no site, counting what it left off", () => {
        const { send } = feed();
        send(body({ turns: 3 }));
        expect(send(body({ turns: 2 }))).toEqual({
            class: "mutated",
            lane: "main",
            model: "claude-opus-5",
            blocks: HEAD + 5,
            shared: HEAD + 5,
            gapMs: MINUTE,
            ttlMs: 5 * MINUTE,
            dropped: 2,
        });
    });

    test("a body that is not a Messages request is not read", () => {
        const tracker = createCacheBreakTracker();
        expect(tracker.observe(sent({ model: "claude-opus-5", input: "hello" }), {}, 0)).toBeUndefined();
        expect(tracker.observe(sent("hello"), {}, 0)).toBeUndefined();
    });
});

describe("streams kept apart", () => {
    test("an in-process subagent's requests are its own stream, and the main thread is read against its own", () => {
        const { send } = feed();
        send(body({ turns: 1 }));
        const agent: StreamHints = { conversationId: "c-1", agentId: "agent-7" };
        expect(send(body({ turns: 0, system: ["You are an Explore agent."] }), agent)).toMatchObject({ class: "new", lane: "subagent" });
        expect(send(body({ turns: 1, system: ["You are an Explore agent."] }), agent)).toMatchObject({ class: "extends", lane: "subagent" });
        expect(send(body({ turns: 2 }))).toMatchObject({ class: "extends", lane: "main", shared: HEAD + 3 });
    });

    test("a side request with its own system prompt and message, unnamed by any header, opens a stream of its own", () => {
        const { send } = feed();
        send(body({ turns: 1 }));
        expect(send(body({ turns: 0, tools: [], system: ["Summarize what the agent is doing."], last: "the transcript so far" }))).toMatchObject({ class: "new" });
        expect(send(body({ turns: 2 }))).toMatchObject({ class: "extends", shared: HEAD + 3 });
    });

    test("a side request the harness names by class, or on another model, is never read against the main thread", () => {
        const { send } = feed();
        send(body({ turns: 1 }));
        expect(send(body({ turns: 1, tools: [] }), { conversationId: "c-1", requestClass: "auxiliary" })).toMatchObject({ class: "new", lane: "auxiliary" });
        expect(send(body({ turns: 1, model: "claude-haiku-4-5" }))).toMatchObject({ class: "new", model: "claude-haiku-4-5" });
        expect(send(body({ turns: 2 }))).toMatchObject({ class: "extends", lane: "main" });
    });

    test("a compaction the harness names forks the main prefix in a lane of its own, and the main thread goes on extending", () => {
        const { send } = feed();
        send(body({ turns: 2 }));
        const compaction: StreamHints = { conversationId: "c-1", requestClass: "compaction" };
        expect(send(body({ turns: 3, last: "Summarize the conversation so far." }), compaction)).toMatchObject({ class: "new", lane: "compaction" });
        expect(send(body({ turns: 3 }))).toMatchObject({ class: "extends", lane: "main", shared: HEAD + 5 });
    });

    test("two harness sessions of one conversation, and two conversations, are separate streams", () => {
        const { send } = feed();
        send(body({ turns: 1, session: "s-1" }));
        expect(send(body({ turns: 2, session: "s-2" }))).toMatchObject({ class: "new" });
        expect(send(body({ turns: 2 }), { conversationId: "c-2" })).toMatchObject({ class: "new" });
        expect(send(body({ turns: 2, session: "s-1" }))).toMatchObject({ class: "extends" });
    });

    test("the session header wins over the metadata", () => {
        const { send } = feed();
        send(body({ turns: 1, session: "s-1" }), { conversationId: "c-1", session: "header-session" });
        expect(send(body({ turns: 2, session: "s-other" }), { conversationId: "c-1", session: "header-session" })).toMatchObject({ class: "extends" });
    });
});

describe("what it holds", () => {
    test("no reading carries the request's text", () => {
        const { send } = feed();
        const readings = [send(body({ turns: 1 })), send(body({ turns: 2, tools: ["Bash"] })), send(body({ turns: 3, tools: ["Bash"] }))];
        for (const reading of readings) {
            expect(JSON.stringify(reading)).not.toContain("Kowalski");
            expect(JSON.stringify(reading)).not.toContain("44051401458");
        }
    });

    test("streams are bounded, the least recently used dropped first", () => {
        const tracker = createCacheBreakTracker({ streams: 2 });
        const first = sent(body({ turns: 1 }));
        tracker.observe(first, { conversationId: "a" }, 1);
        tracker.observe(first, { conversationId: "b" }, 2);
        tracker.observe(first, { conversationId: "a" }, 3);
        tracker.observe(first, { conversationId: "c" }, 4);
        expect(tracker.streams()).toBe(2);
        expect(tracker.observe(sent(body({ turns: 2 })), { conversationId: "a" }, 5)?.class).toBe("extends");
        expect(tracker.observe(sent(body({ turns: 2 })), { conversationId: "b" }, 6)?.class).toBe("new");
    });

    test("a stream idle past its limit is dropped", () => {
        const tracker = createCacheBreakTracker({ idleMs: 10 * MINUTE });
        tracker.observe(sent(body({ turns: 1 })), { conversationId: "a" }, 0);
        tracker.observe(sent(body({ turns: 1 })), { conversationId: "b" }, 9 * MINUTE);
        // The sweep at 12 minutes drops `a` (idle 12) and keeps `b` (idle 3).
        tracker.observe(sent(body({ turns: 1 })), { conversationId: "c" }, 12 * MINUTE);
        expect(tracker.streams()).toBe(2);
        expect(tracker.observe(sent(body({ turns: 2 })), { conversationId: "b" }, 13 * MINUTE)?.class).toBe("extends");
    });
});

describe("sessionOfUserId", () => {
    test("reads Claude Code's JSON user id and the older underscored one", () => {
        expect(sessionOfUserId(JSON.stringify({ device_id: "d", session_id: "5f0c-session" }))).toBe("5f0c-session");
        expect(sessionOfUserId("user_ab12_account_9c3e_session_0b7d1c2e-1111-4222-8333-944455556666")).toBe("0b7d1c2e-1111-4222-8333-944455556666");
        expect(sessionOfUserId("{not json")).toBeUndefined();
        expect(sessionOfUserId("someone")).toBeUndefined();
    });
});
