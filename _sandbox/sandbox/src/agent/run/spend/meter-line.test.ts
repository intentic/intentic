import type { HookInput, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { opt } from "../../../opt.js";
import { MeterLine, meterText, resetMeterFacts } from "./meter-line.js";

afterEach(resetMeterFacts);

// SAFETY: each fixture carries every field the meter reads of its SDK message; the rest are never consulted.
const sdk = (message: unknown): SDKMessage => message as SDKMessage;

const requestStart = (input: number, read: number, written: number, parent: string | null = null): SDKMessage =>
    sdk({
        type: "stream_event",
        parent_tool_use_id: parent,
        event: { type: "message_start", message: { model: "claude-opus-5-5", usage: { input_tokens: input, cache_read_input_tokens: read, cache_creation_input_tokens: written } } },
    });

const answer = (id: string, model: string, usage: { input_tokens: number; output_tokens: number }): SDKMessage =>
    sdk({ type: "assistant", parent_tool_use_id: null, message: { id, model, usage, content: [] } });

const result = (modelUsage: Record<string, { inputTokens: number; outputTokens: number; costUSD: number; contextWindow: number }>): SDKMessage =>
    sdk({
        type: "result",
        modelUsage: Object.fromEntries(
            Object.entries(modelUsage).map(([model, row]) => [model, { ...row, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, webSearchRequests: 0, maxOutputTokens: 0 }]),
        ),
    });

// FreeHand's line (arXiv 2612.02442) in about thirty tokens: the window and dollars where known, else left out or in
// input-token equivalents (burn-weight.ts).
test("the line says the context against the window, the turn's dollars and its minutes, and what it cannot know it leaves out", () => {
    expect(meterText({ contextTokens: 84_210, window: 200_000, usd: 1.234, weighted: 9, elapsedMs: 852_000 })).toBe(
        "[harness] context 84.2k / 200k tokens · turn spend $1.23 · 14.2 min elapsed",
    );
    expect(meterText({ contextTokens: 950, window: undefined, usd: undefined, weighted: 1_243_900, elapsedMs: 30_000 })).toBe(
        "[harness] context 950 tokens · turn spend 1.24M input-token equivalents · 0.5 min elapsed",
    );
    expect(meterText({ contextTokens: undefined, window: undefined, usd: undefined, weighted: 0, elapsedMs: 0 })).toBe("[harness] turn spend 0 input-token equivalents · 0.0 min elapsed");
});

test("the context is the main thread's last request whole, and the spend counts each message once, a helper's included", () => {
    const meter = new MeterLine("opus", 0);
    meter.observe(requestStart(1_000, 50_000, 2_000));
    // A subagent's request is its own context, not this thread's.
    meter.observe(requestStart(9, 9, 9, "toolu_child"));
    meter.observe(answer("msg_1", "claude-opus-5-5", { input_tokens: 1_000, output_tokens: 100 }));
    // The CLI hands a message on once per content block, each with the usage as it then stood.
    meter.observe(answer("msg_1", "claude-opus-5-5", { input_tokens: 1_000, output_tokens: 300 }));
    meter.observe(answer("msg_2", "claude-haiku-4-5", { input_tokens: 200, output_tokens: 10 }));

    expect(meter.reading(60_000)).toEqual({ contextTokens: 53_000, window: undefined, usd: undefined, weighted: 1_000 + 5 * 300 + 200 + 5 * 10, elapsedMs: 60_000 });
});

// A result reports each model's window and dollars (the CLI's modelUsage); a later turn on the same model reads both from
// its first tool result on, a model nobody priced yet keeps the spend in input-token equivalents.
test("a result teaches the window and each model's rate, which every later turn's line reads", () => {
    const first = new MeterLine("opus[1m]", 0);
    first.observe(requestStart(10, 0, 0));
    first.observe(result({ "claude-opus-5-5[1m]": { inputTokens: 1_000_000, outputTokens: 0, costUSD: 5, contextWindow: 1_000_000 } }));

    const next = new MeterLine("opus[1m]", 0);
    next.observe(requestStart(100_000, 0, 0));
    next.observe(answer("msg_1", "claude-opus-5-5", { input_tokens: 100_000, output_tokens: 2_000 }));
    expect(next.line(120_000)).toBe("[harness] context 100k / 1M tokens · turn spend $0.55 · 2.0 min elapsed");

    next.observe(answer("msg_2", "claude-haiku-4-5", { input_tokens: 1_000, output_tokens: 0 }));
    expect(next.reading(120_000).usd).toBeUndefined();
    // A standard-window session of the same API model learned no window of its own.
    expect(new MeterLine("opus", 0).reading(0).window).toBeUndefined();
});

const hookInput = (event: "PostToolUse" | "PostToolUseFailure", agentId?: string): HookInput =>
    // SAFETY: the fields the meter's hook reads, the event name and whose call it was; the rest are never consulted.
    ({ hook_event_name: event, session_id: "s", transcript_path: "", cwd: "/", tool_name: "Read", tool_input: {}, tool_use_id: "t", ...opt("agent_id", agentId) }) as HookInput;

test("the hooks say the line after a main-thread result, failed or not, never twice alike and never for a subagent's call", async () => {
    const meter = new MeterLine(undefined, Date.now());
    meter.observe(requestStart(500, 0, 0));
    const hooks = meter.hooks();
    const ask = async (event: "PostToolUse" | "PostToolUseFailure", agentId?: string) =>
        hooks[event]?.[0]?.hooks[0]?.(hookInput(event, agentId), "t", { signal: new AbortController().signal });

    expect(await ask("PostToolUse", "agent-1")).toEqual({});
    // Nothing spent yet is nothing in any unit.
    expect(await ask("PostToolUse")).toEqual({
        hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: "[harness] context 500 tokens · turn spend $0.00 · 0.0 min elapsed" },
    });
    expect(await ask("PostToolUse")).toEqual({});
    meter.observe(answer("msg_1", "claude-opus-5-5", { input_tokens: 500, output_tokens: 20 }));
    expect(await ask("PostToolUseFailure")).toEqual({
        hookSpecificOutput: { hookEventName: "PostToolUseFailure", additionalContext: "[harness] context 500 tokens · turn spend 600 input-token equivalents · 0.0 min elapsed" },
    });
});
