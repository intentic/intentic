import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { WORKSPACE_ROOT } from "@intentic/constants";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { type QueryFn, streamSdk } from "./claude-code-stream.js";
import { SPENT_WORDS } from "../frames/limits/limit-cause.testing.js";

const refused = "Failed to authenticate: OAuth token revoked. Please log in again or contact your administrator.";
const repeated = new Error(`Claude Code returned an error result: ${refused}`);
// SAFETY: Partial SDK wire fixture supplying every assistant field read by streamSdk in these cases.
const assistant = {
    type: "assistant",
    session_id: "session",
    error: "authentication_failed",
    message: { content: [{ type: "text", text: refused }] },
} as SDKMessage;
const failure: AgentEvent = { kind: "error", code: "claude-token-refused", message: refused };
const opening: AgentEvent[] = [{ kind: "session", sessionId: "session" }, failure];

// A failure the CLI goes on past, unlike a refused credential, which ends the stream where it is said: what the stream
// reads after a failure is tried on this one.
const overloaded = "API Error: 529 Overloaded. This is a server-side issue, usually temporary.";
const repeatedOutage = new Error(`Claude Code returned an error result: ${overloaded}`);
// SAFETY: The refusal fixture with another category and sentence; still every assistant field the fold reads.
const outage = { ...assistant, error: "overloaded", message: { content: [{ type: "text", text: overloaded }] } } as SDKMessage;
const outageOpening: AgentEvent[] = [
    { kind: "session", sessionId: "session" },
    { kind: "error", code: "provider-outage", message: overloaded },
];

// A real Query can throw while reading or closing after it already reported the provider's refusal.
const query = (messages: readonly SDKMessage[], exit?: Error): QueryFn =>
    () => {
        const stream = (async function* () {
            yield* messages;
            if (exit !== undefined) {
                throw exit;
            }
        })();
        if (exit !== undefined) {
            stream.return = async () => {
                throw exit;
            };
        }
        return stream;
    };

const collect = async (queryFn: QueryFn, frames: AgentEvent[] = [], unsays = false): Promise<AgentEvent[]> => {
    for await (const frame of streamSdk({
        queryFn,
        prompt: "finish the work",
        options: {},
        cwd: WORKSPACE_ROOT,
        tmuxEnabled: false,
        browserOutputDir: undefined,
        steering: undefined,
        redeliver: undefined,
        allowance: undefined,
        routed: undefined,
        subagents: undefined,
        checklistSeed: undefined,
        carriedCostUsd: 0,
        posture: { mode: "default" },
        unsays,
    })) {
        frames.push(frame);
    }
    return frames;
};

const result = (subtype: "success" | "error_during_execution", message = refused): SDKMessage => {
    if (subtype === "success") {
        // SAFETY: Partial SDK success with a provider refusal; no accounting or context was reported.
        return { type: "result", subtype, is_error: true, result: message } as SDKMessage;
    }
    // SAFETY: Partial SDK error result; the fold reads errors and treats absent accounting as unreported.
    return { type: "result", subtype, is_error: true, errors: [message] } as SDKMessage;
};

// The SDK rewrites its exit error only after a result, so every repeat follows one.
test.each(["success", "error_during_execution"] as const)(
    "a refused credential keeps its classified failure when the SDK repeats it on exit after %s",
    async (subtype) => {
        expect(await collect(query([assistant, result(subtype)], repeated))).toEqual(opening);
    },
);

// A spent allowance and a throttle reword the provider's sentence in their frame (limit-cause.ts tells them apart by the
// words); the SDK still repeats the sentence.
test.each([
    ["a spent allowance", "rate_limit", "rate_limit", SPENT_WORDS.claude],
    ["a throttle", "rate_limit", "provider-outage", "API Error: request refused upstream"],
] as const)("%s keeps its reworded classified failure when the SDK repeats the provider's sentence", async (_case, error, code, said) => {
    // SAFETY: The shared refusal fixture with another category and sentence; still every assistant field the fold reads.
    const reworded = { ...assistant, error, message: { content: [{ type: "text", text: said }] } } as SDKMessage;
    const frames = await collect(query([reworded, result("error_during_execution", said)], new Error(`Claude Code returned an error result: ${said}`)));
    expect(frames).toEqual([{ kind: "session", sessionId: "session" }, expect.objectContaining({ kind: "error", code })]);
    expect(frames[1]).not.toEqual(expect.objectContaining({ message: said }));
});

test("a result repeating the refusal keeps the same failure without needing an exit exception", async () => {
    expect(await collect(query([assistant, result("error_during_execution")]))).toEqual(opening);
});

test("an unrelated SDK exit still surfaces", async () => {
    const exit = new Error("Claude Code returned an error result: a different failure");
    const frames: AgentEvent[] = [];
    await expect(collect(query([assistant], exit), frames)).rejects.toThrow(exit);
    expect(frames).toEqual(opening);
});

test.each([
    ["a later successful result", { type: "result", subtype: "success", is_error: false }],
    ["a new main-thread response", { type: "stream_event", parent_tool_use_id: null, event: { type: "message_start" } }],
])("%s retires the earlier failure", async (_case, next) => {
    const frames: AgentEvent[] = [];
    // SAFETY: neither reports accounting or context; these are the only fields the fold reads.
    await expect(collect(query([outage, next as SDKMessage], repeatedOutage), frames)).rejects.toThrow(repeatedOutage);
    expect(frames).toEqual(outageOpening);
});

test("a child's response leaves the main-thread refusal standing", async () => {
    const child = { ...outage, parent_tool_use_id: "child" };
    if (child.type === "assistant") {
        delete child.error;
    }
    expect(await collect(query([outage, child], repeatedOutage))).toEqual(outageOpening);
});

test("a child's refusal cannot suppress the main thread's exit", async () => {
    // SAFETY: Same refusal fixture, attributed to a child instead of this conversation's main thread.
    const child = { ...assistant, parent_tool_use_id: "child" } as SDKMessage;
    const frames: AgentEvent[] = [];
    await expect(collect(query([child], repeated), frames)).rejects.toThrow(repeated);
    expect(frames).toEqual([{ kind: "session", sessionId: "session" }]);
});

test("a result reporting a different failure still ends as a harness failure", async () => {
    const frames: AgentEvent[] = [];
    await expect(collect(query([outage, result("error_during_execution", "different failure")], repeatedOutage), frames)).rejects.toThrow(
        repeatedOutage,
    );
    expect(frames).toEqual([
        ...outageOpening,
        { kind: "error", code: "harness-incomplete", message: "agent did not complete (error_during_execution)" },
    ]);
});

// 2026-12-05 (owl-mf86): the CLI said the token was refused, ended its run, and stayed up, silent, for a background task,
// until the stall guard's fifteen minutes ended the turn as an outage that no re-mint followed. Now the refusal ends it.
test("a refused credential ends the stream where it is said, the CLI interrupted and closed rather than waited on", async () => {
    const calls: string[] = [];
    // SAFETY: Partial SDK wire fixtures: the level signal's task list and an error result, every field the boundary reads.
    const tasks = {
        type: "system",
        subtype: "background_tasks_changed",
        session_id: "session",
        tasks: [{ task_id: "t1", task_type: "local_agent" }],
    } as SDKMessage;
    const queryFn: QueryFn = () => {
        const stream = (async function* () {
            yield tasks;
            yield assistant;
            yield result("success");
            // The CLI holds itself open for the task still alive, and says nothing more.
            await new Promise<never>(() => undefined);
        })();
        stream.return = async () => {
            calls.push("closed");
            return { done: true, value: undefined };
        };
        return Object.assign(stream, {
            interrupt: async () => {
                calls.push("interrupt");
                return undefined;
            },
        });
    };
    expect(await collect(queryFn)).toEqual(opening);
    expect(calls).toEqual(["interrupt", "closed"]);
});

test("suppressing a repeated exit still accounts for the last requests", async () => {
    // SAFETY: Partial assistant with every field the failure and accounting folds read, including message id and usage.
    const metered = {
        type: "assistant",
        session_id: "session",
        error: "authentication_failed",
        message: { id: "message", content: [{ type: "text", text: refused }], usage: { input_tokens: 12, output_tokens: 3 } },
    } as SDKMessage;
    const counted = { inputTokens: 12, outputTokens: 3, cacheReadTokens: 0, cacheCreationTokens: 0, stream: expect.any(String) };
    // Said as it is counted, then owed at the end, under the stream's one id.
    expect(await collect(query([metered], repeated))).toEqual([{ kind: "session", sessionId: "session" }, { kind: "spend", ...counted }, failure, { kind: "usage", ...counted }]);
});

// All 72 stopped turns of ten days were filed at no tokens (2026-12-25): the CLI throws once it is aborted, and what its
// requests had spent went with the throw.
test("a stream that throws, as a stopped one does, says what its requests spent before the throw goes on", async () => {
    // SAFETY: Partial assistant with every field the accounting fold reads.
    const metered = {
        type: "assistant",
        session_id: "session",
        message: { id: "message", content: [{ type: "text", text: "on it" }], usage: { input_tokens: 12, output_tokens: 3 } },
    } as SDKMessage;
    const stopped = new Error("Claude Code process aborted by user");
    const frames: AgentEvent[] = [];
    await expect(collect(query([metered], stopped), frames)).rejects.toThrow(stopped);
    expect(frames.at(-1)).toEqual({ kind: "usage", inputTokens: 12, outputTokens: 3, cacheReadTokens: 0, cacheCreationTokens: 0, stream: expect.any(String) });
});

// The daemon carries an agent's model traffic, so its end breaks off the answer of an agent that outlives it (run/held).
// What the CLI says then, as Claude Code 2.1 said it (2026-12-31).
describe("an answer that broke off under a held agent", () => {
    // SAFETY: Partial SDK stream events; every field the fold reads of these is here.
    const streamed = (event: object, more: object = {}): SDKMessage => ({ type: "stream_event", session_id: "session", parent_tool_use_id: null, event, ...more }) as SDKMessage;
    const says = (index: number, delta: object): SDKMessage => streamed({ type: "content_block_delta", index, delta });
    const start = streamed({ type: "message_start", message: { model: "claude-opus-4-6", usage: {} } });
    const abandonedFrom = (index: number): SDKMessage => streamed({ type: "message_stop" }, { abandoned_blocks: { from_block_index: index } });
    const half = [start, says(0, { type: "thinking_delta", thinking: "Hm." }), says(1, { type: "text_delta", text: "All " }), says(1, { type: "text_delta", text: "of" })];
    const cut = {
        type: "assistant",
        session_id: "session",
        parent_tool_use_id: null,
        error: "server_error",
        message: { stop_reason: "tool_use", content: [{ type: "text", text: "API Error: Connection lost mid-response. The response above may be incomplete." }] },
    } as unknown as SDKMessage;

    test("takes back what was said from the block the CLI drops, and no more", async () => {
        const back = async (index: number) => (await collect(query([...half, abandonedFrom(index)]), [], true)).filter(({ kind }) => kind === "unsaid");
        expect(await back(0)).toEqual([{ kind: "unsaid", text: 6, thinking: 3 }]);
        expect(await back(1)).toEqual([{ kind: "unsaid", text: 6, thinking: 0 }]);
        expect(await back(2)).toEqual([]);
    });

    test("fails nothing where the CLI has a whole call to go on with", async () => {
        const kinds = (await collect(query([...half, abandonedFrom(2), cut, start]), [], true)).map(({ kind }) => kind);
        expect(kinds).not.toContain("error");
    });

    test("reads as it always has for any other turn", async () => {
        const frames = await collect(query([...half, abandonedFrom(0), cut]));
        expect(frames.filter(({ kind }) => kind === "unsaid")).toEqual([]);
        expect(frames).toContainEqual(expect.objectContaining({ kind: "error", code: "provider-outage" }));
    });
});
