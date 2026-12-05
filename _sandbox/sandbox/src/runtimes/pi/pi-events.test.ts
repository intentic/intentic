import { codedFailure } from "../../agent/run/frames/error-frames.js";
import { WORKSPACE_ROOT } from "@intentic/constants";
import { createPiEventMapper } from "./pi-events.js";

/* The Pi event → AgentEvent mapping, exercised as the pure table it is: one Pi RPC event in, its frames out. */

const CWD = WORKSPACE_ROOT;

test("assistant text streams as deltas with a text_end boundary; thinking rides its own frame", () => {
    const mapper = createPiEventMapper(CWD);

    expect(mapper.map({ type: "message_update", assistantMessageEvent: { type: "thinking_delta", delta: "hmm" } })).toEqual([
        { kind: "thinking", text: "hmm" },
    ]);
    expect(mapper.map({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "Hello " } })).toEqual([
        { kind: "delta", text: "Hello " },
    ]);
    expect(mapper.map({ type: "message_update", assistantMessageEvent: { type: "text_end", content: "Hello world" } })).toEqual([
        { kind: "text_end" },
    ]);
    // Empty deltas and argument streaming have no UI mapping.
    expect(mapper.map({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "" } })).toEqual([]);
    expect(mapper.map({ type: "message_update", assistantMessageEvent: { type: "toolcall_delta", delta: '{"co' } })).toEqual([]);
});

test("a plan mapper holds text back instead of streaming it", () => {
    const mapper = createPiEventMapper(CWD, true);

    expect(mapper.map({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "1. Do the" } })).toEqual([]);
    expect(mapper.map({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: " thing" } })).toEqual([]);
    expect(mapper.map({ type: "message_update", assistantMessageEvent: { type: "text_end" } })).toEqual([]);
    expect(mapper.capture().planText).toBe("1. Do the thing");
});

test("on a turn whose output is repaired in full, reasoning a server left in the prose streams as thinking", () => {
    const mapper = createPiEventMapper(CWD, false, true);
    const text = (delta: string) => mapper.map({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta } });

    expect(text("<think>The config")).toEqual([{ kind: "thinking", text: "The config" }]);
    expect(text(" says 8123.</think>\n\n8123")).toEqual([
        { kind: "thinking", text: " says 8123." },
        { kind: "delta", text: "8123" },
    ]);
    expect(mapper.map({ type: "message_update", assistantMessageEvent: { type: "text_end" } })).toEqual([{ kind: "text_end" }]);
    // Without the repair, the tags are prose like any other.
    expect(createPiEventMapper(CWD).map({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "<think>x</think>" } })).toEqual([
        { kind: "delta", text: "<think>x</think>" },
    ]);
});

test("a tool call maps start → streamed output → completion, deriving the edit diff from its args", () => {
    const mapper = createPiEventMapper(CWD);

    expect(mapper.map({ type: "tool_execution_start", toolCallId: "c1", toolName: "bash", args: { command: "pnpm test" } })).toEqual([
        { kind: "tool_call", id: "c1", name: "Bash", category: "execute", status: "in_progress", target: "pnpm test" },
    ]);
    expect(mapper.map({ type: "tool_execution_update", toolCallId: "c1", partialResult: { content: [{ type: "text", text: "1 passed" }] } })).toEqual(
        [{ kind: "tool_call_update", id: "c1", content: [{ type: "text", text: "1 passed" }] }],
    );
    expect(
        mapper.map({
            type: "tool_execution_end",
            toolCallId: "c1",
            toolName: "bash",
            isError: false,
            result: { content: [{ type: "text", text: "1 passed" }] },
        }),
    ).toEqual([{ kind: "tool_call_update", id: "c1", status: "completed", content: [{ type: "text", text: "1 passed" }] }]);

    // An edit's completion carries structured diffs derived from its (final) input, one per hunk: Pi's edit
    // takes `{path, edits: [{oldText, newText}]}`, with the path workspace-relative.
    expect(
        mapper.map({
            type: "tool_execution_start",
            toolCallId: "c2",
            toolName: "edit",
            args: {
                path: "src/app.ts",
                edits: [
                    { oldText: "a", newText: "b" },
                    { oldText: "c", newText: "d" },
                ],
            },
        }),
    ).toEqual([
        {
            kind: "tool_call",
            id: "c2",
            name: "Edit",
            category: "edit",
            status: "in_progress",
            target: "src/app.ts",
            locations: [{ path: "src/app.ts" }],
        },
    ]);
    const end = mapper.map({ type: "tool_execution_end", toolCallId: "c2", toolName: "edit", isError: false, result: { content: [] } });
    expect(end).toEqual([
        {
            kind: "tool_call_update",
            id: "c2",
            status: "completed",
            content: [
                { type: "diff", path: "src/app.ts", oldText: "a", newText: "b" },
                { type: "diff", path: "src/app.ts", oldText: "c", newText: "d" },
            ],
        },
    ]);

    // A write is one whole-file diff derived from its `{path, content}` input.
    mapper.map({ type: "tool_execution_start", toolCallId: "c3", toolName: "write", args: { path: "notes.md", content: "hello" } });
    expect(mapper.map({ type: "tool_execution_end", toolCallId: "c3", toolName: "write", isError: false, result: { content: [] } })).toEqual([
        { kind: "tool_call_update", id: "c3", status: "completed", content: [{ type: "diff", path: "notes.md", newText: "hello" }] },
    ]);
});

test("a failing tool reports failed with its error text; a call first seen at its end arrives whole", () => {
    const mapper = createPiEventMapper(CWD);
    mapper.map({ type: "tool_execution_start", toolCallId: "c1", toolName: "bash", args: { command: "boom" } });
    expect(
        mapper.map({
            type: "tool_execution_end",
            toolCallId: "c1",
            toolName: "bash",
            isError: true,
            result: { content: [{ type: "text", text: "exit 1" }] },
        }),
    ).toEqual([{ kind: "tool_call_update", id: "c1", status: "failed", content: [{ type: "text", text: "exit 1" }] }]);

    expect(
        mapper.map({
            type: "tool_execution_end",
            toolCallId: "ghost",
            toolName: "read",
            isError: false,
            result: { content: [{ type: "text", text: "…" }] },
        }),
    ).toEqual([{ kind: "tool_call", id: "ghost", name: "Read", category: "read", status: "completed", content: [{ type: "text", text: "…" }] }]);
});

test("assistant usage sums across messages into one frame; an error stop surfaces as an error", () => {
    const mapper = createPiEventMapper(CWD);

    expect(
        mapper.map({
            type: "message_end",
            message: {
                role: "assistant",
                stopReason: "toolUse",
                usage: { input: 100, output: 10, cacheRead: 5, cacheWrite: 2, cost: { total: 0.01 } },
            },
        }),
    ).toEqual([]);
    mapper.map({
        type: "message_end",
        message: { role: "assistant", stopReason: "stop", usage: { input: 50, output: 20, cacheRead: 0, cacheWrite: 0, cost: { total: 0.02 } } },
    });
    expect(mapper.usage()).toEqual({
        kind: "usage",
        inputTokens: 150,
        outputTokens: 30,
        cacheReadTokens: 5,
        cacheCreationTokens: 2,
        costUsd: 0.03,
    });

    expect(mapper.map({ type: "message_end", message: { role: "assistant", stopReason: "error", errorMessage: "overloaded" } })).toEqual([
        { kind: "error", message: "overloaded" },
    ]);
    expect(mapper.capture().errored).toBe(true);
});

test("a mapper that saw no usage emits no usage frame", () => {
    expect(createPiEventMapper(CWD).usage()).toBeUndefined();
});

test("auto-retry surfaces as provider_retry, and a spent retry budget as the turn's error", () => {
    const mapper = createPiEventMapper(CWD);

    const [retry] = mapper.map({ type: "auto_retry_start", attempt: 1, maxAttempts: 3, delayMs: 2000, errorMessage: "529" });
    expect(retry).toMatchObject({ kind: "provider_retry", attempt: 1, maxAttempts: 3 });
    expect((retry as { nextAttemptAt?: number }).nextAttemptAt).toBeGreaterThan(Date.now() - 1000);

    expect(mapper.map({ type: "auto_retry_end", success: true, attempt: 2 })).toEqual([]);
    expect(mapper.map({ type: "auto_retry_end", success: false, attempt: 3, finalError: "529 overloaded" })).toEqual([
        { kind: "error", message: "529 overloaded" },
    ]);
});

test("compaction reports its trigger and token movement; user echoes and lifecycle brackets are dropped", () => {
    const mapper = createPiEventMapper(CWD);

    expect(
        mapper.map({ type: "compaction_end", reason: "threshold", result: { tokensBefore: 150_000, estimatedTokensAfter: 32_000 }, aborted: false }),
    ).toEqual([{ kind: "compact", trigger: "threshold", preTokens: 150_000, postTokens: 32_000 }]);
    expect(mapper.map({ type: "compaction_end", reason: "manual", result: null, aborted: true })).toEqual([]);

    expect(mapper.map({ type: "message_end", message: { role: "user", content: "hi" } })).toEqual([]);
    for (const type of ["agent_start", "agent_end", "turn_start", "turn_end", "message_start", "queue_update", "compaction_start"]) {
        expect(mapper.map({ type }), type).toEqual([]);
    }
});

// Pi's own client passes the provider's sentence on, as it said it; the door every runtime's frames go out by codes it
// (codedFailure), so the turn waits for the reset whichever loop it ran on.
// Coded at the door by its words (limit-cause.ts): a 429 that shows nothing spent is a throttle, never a spent allowance.
test("a provider's rate limit, as Pi reports it, goes out in its words and is coded at the door", () => {
    const mapper = createPiEventMapper(WORKSPACE_ROOT);
    const [spent] = mapper.map({ type: "auto_retry_end", success: false, finalError: "429 rate_limit_error: Too many requests" });
    expect(spent).toEqual({ kind: "error", message: "429 rate_limit_error: Too many requests" });
    const [outgrown] = mapper.map({
        type: "message_end",
        message: { role: "assistant", stopReason: "error", errorMessage: "prompt is too long: maximum context length is 200000 tokens" },
    });
    expect([spent, outgrown].map((frame) => (frame?.kind === "error" ? codedFailure(frame).code : undefined))).toEqual(["provider-outage", "context-overflow"]);
    expect(spent?.kind === "error" ? codedFailure(spent).throttle : undefined).toBe(true);
});
