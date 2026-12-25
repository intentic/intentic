import { oneLine } from "@intentic/base/one-line";
import type { EndpointConfig } from "@intentic/sandbox-contract/schemas/capabilities";
import type { Model } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { refusedFetchError } from "@intentic/testing/real-failures";
import { LOCAL_SMOKE_TIMEOUT_MS, REMOTE_SMOKE_TIMEOUT_MS, smokeTestToolCalls, smokeTimeoutMs } from "./endpoint-smoke.js";

// A model server reduced to its chat route: it records what it was sent and answers with the reply a real server gave
// for each case (llama.cpp, Ollama, vLLM, the Messages API). No live server is reached.

interface Sent {
    readonly url: string;
    readonly body: Record<string, unknown>;
}

const fakeFetch = (answer: (url: string, init: RequestInit | undefined) => Promise<Response>): typeof fetch =>
    Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => answer(String(input), init), { preconnect: () => undefined });

const serverAnswering = (status: number, reply: object) => {
    const sent: Sent[] = [];
    const fetchImpl = fakeFetch(async (url, init) => {
        sent.push({ url, body: JSON.parse(String(init?.body)) });
        return new Response(JSON.stringify(reply), { status, headers: { "content-type": "application/json" } });
    });
    return { sent, fetchImpl };
};

const local: EndpointConfig = { baseUrl: "http://host.docker.internal:11434/v1", protocol: "openai" };
const qwen: Model = { id: "qwen3:8b", label: "qwen3:8b" };

const chatReply = (message: Record<string, unknown>, finishReason = "stop") => ({
    choices: [{ index: 0, message: { role: "assistant", ...message }, finish_reason: finishReason }],
});
const toolCall = (name: string, args: string) => ({ content: null, tool_calls: [{ id: "call_1", type: "function", function: { name, arguments: args } }] });

test("a model that calls the tool with a city is verified, asked the way a turn asks", async () => {
    const server = serverAnswering(200, chatReply(toolCall("get_weather", `{"city": "Paris"}`), "tool_calls"));
    expect(await smokeTestToolCalls(local, qwen, { fetchImpl: server.fetchImpl })).toEqual({ kind: "verified" });
    const [request] = server.sent;
    expect(request?.url).toBe("http://host.docker.internal:11434/v1/chat/completions");
    expect(request?.body).toMatchObject({ model: "qwen3:8b", temperature: 0, stream: false });
    expect(request?.body["max_tokens"]).toBeLessThanOrEqual(1024);
    expect(request?.body["tools"]).toEqual([expect.objectContaining({ type: "function", function: expect.objectContaining({ name: "get_weather" }) })]);
    // Auto, as a turn sends it, and no window: Ollama reloads a model asked for at another one.
    expect(Object.keys(request?.body ?? {})).not.toEqual(expect.arrayContaining(["tool_choice"]));
    expect(request?.body).not.toHaveProperty("options");
    expect(request?.body).not.toHaveProperty("num_ctx");
});

test("a model that answers in prose fails, with what it said", async () => {
    const server = serverAnswering(200, chatReply({ content: "I can't check live weather, but Paris is usually mild." }));
    const outcome = await smokeTestToolCalls(local, qwen, { fetchImpl: server.fetchImpl });
    expect(outcome).toEqual({ kind: "failed", reason: "answered in text without calling the tool: I can't check live weather, but Paris is usually mild." });
});

test("a call written out as text in the content fails as a call the server never parsed", async () => {
    const hermes = `<tool_call>\n{"name": "get_weather", "arguments": {"city": "Paris"}}\n</tool_call>`;
    const bare = `{"name": "get_weather", "parameters": {"city": "Paris"}}`;
    for (const content of [hermes, bare, "[TOOL_CALLS] get_weather"]) {
        const outcome = await smokeTestToolCalls(local, qwen, { fetchImpl: serverAnswering(200, chatReply({ content })).fetchImpl });
        expect(outcome).toMatchObject({ kind: "failed", reason: expect.stringMatching(/^wrote the call as text instead of making it: /) });
    }
});

test("a call whose arguments are not JSON, or lack the city, fails with what it sent", async () => {
    const broken = await smokeTestToolCalls(local, qwen, { fetchImpl: serverAnswering(200, chatReply(toolCall("get_weather", `{"city": "Par`))).fetchImpl });
    expect(broken).toEqual({ kind: "failed", reason: `called get_weather with arguments that are not JSON: {"city": "Par` });
    const missing = await smokeTestToolCalls(local, qwen, { fetchImpl: serverAnswering(200, chatReply(toolCall("get_weather", `{"town": "Paris"}`))).fetchImpl });
    expect(missing).toEqual({ kind: "failed", reason: `called get_weather without the required city: {"town": "Paris"}` });
    const other = await smokeTestToolCalls(local, qwen, { fetchImpl: serverAnswering(200, chatReply(toolCall("search", `{}`))).fetchImpl });
    expect(other).toEqual({ kind: "failed", reason: "called search instead of get_weather" });
});

test("a reply cut at the token cap without a call fails as such", async () => {
    const server = serverAnswering(200, chatReply({ content: "Let me think about which tool fits best here", reasoning_content: "..." }, "length"));
    expect(await smokeTestToolCalls(local, qwen, { fetchImpl: server.fetchImpl })).toEqual({
        kind: "failed",
        reason: "used all 1024 tokens without calling the tool",
    });
});

test("a server refusing the request with tools fails with the message from its error body", async () => {
    const ollama = serverAnswering(400, { error: { message: "registry.ollama.ai/library/gemma3:4b does not support tools", type: "api_error" } });
    expect(await smokeTestToolCalls(local, qwen, { fetchImpl: ollama.fetchImpl })).toEqual({
        kind: "failed",
        reason: "HTTP 400: registry.ollama.ai/library/gemma3:4b does not support tools",
    });
    const vllm = serverAnswering(400, { object: "error", message: `"auto" tool choice requires --enable-auto-tool-choice and --tool-call-parser to be set` });
    expect(await smokeTestToolCalls(local, qwen, { fetchImpl: vllm.fetchImpl })).toMatchObject({ kind: "failed", reason: expect.stringContaining("--enable-auto-tool-choice") });
});

test("a server that is busy, down, refuses the key, hits a billing/usage limit or never answers says nothing about the model", async () => {
    for (const status of [503, 529, 429, 402, 401]) {
        const outcome = await smokeTestToolCalls(local, qwen, { fetchImpl: serverAnswering(status, { error: "loading model" }).fetchImpl });
        expect(outcome).toEqual({ kind: "unreachable", reason: `HTTP ${status}: loading model` });
    }
    // Account spend limits and low-credit refusals often arrive as HTTP 400 (Anthropic's Messages API); never a verdict on tool calling.
    for (const message of [
        "You have reached your specified API usage limits. You will regain access on 2027-01-01 at 00:00 UTC.",
        "Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.",
    ]) {
        const outcome = await smokeTestToolCalls(local, qwen, {
            fetchImpl: serverAnswering(400, { type: "error", error: { type: "invalid_request_error", message } }).fetchImpl,
        });
        expect(outcome, message).toEqual({ kind: "unreachable", reason: `HTTP 400: ${oneLine(message, 120)}` });
    }
    const refusal = await refusedFetchError();
    const refused = fakeFetch(async () => {
        throw refusal;
    });
    expect(await smokeTestToolCalls(local, qwen, { fetchImpl: refused })).toEqual({
        kind: "unreachable",
        reason: `could not reach the server: ${oneLine(refusal.message, 120)}`,
    });
    const silent = fakeFetch(
        async (_url, init) => new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal?.reason))),
    );
    expect(await smokeTestToolCalls(local, qwen, { fetchImpl: silent, timeoutMs: 20 })).toEqual({ kind: "unreachable", reason: expect.stringMatching(/^no answer within /) });
});

test("a local server is given minutes, a hosted one a minute", () => {
    expect(smokeTimeoutMs(local)).toBe(LOCAL_SMOKE_TIMEOUT_MS);
    expect(smokeTimeoutMs({ baseUrl: "http://127.0.0.1:40123/v1", protocol: "openai" })).toBe(LOCAL_SMOKE_TIMEOUT_MS);
    expect(smokeTimeoutMs({ baseUrl: "https://openrouter.ai/api/v1", protocol: "openai" })).toBe(REMOTE_SMOKE_TIMEOUT_MS);
    expect(LOCAL_SMOKE_TIMEOUT_MS).toBe(5 * 60_000);
});

test("the endpoint's reasoning profile is honoured: its default effort and template arguments go, omit sends none", async () => {
    const server = serverAnswering(200, chatReply(toolCall("get_weather", `{"city": "Paris"}`)));
    const profiled: Model = { ...qwen, reasoning: { mode: "inherit", allowedEfforts: ["low", "high"], defaultEffort: "low", thinking: false } };
    await smokeTestToolCalls(local, profiled, { fetchImpl: server.fetchImpl });
    expect(server.sent[0]?.body).toMatchObject({ reasoning_effort: "low", chat_template_kwargs: { enable_thinking: false } });
    await smokeTestToolCalls(local, { ...qwen, reasoning: { mode: "omit" } }, { fetchImpl: server.fetchImpl });
    expect(server.sent[1]?.body).not.toHaveProperty("reasoning_effort");
    expect(server.sent[1]?.body).not.toHaveProperty("chat_template_kwargs");
});

test("an Anthropic-protocol endpoint is asked on the Messages API, and its tool_use block is the call", async () => {
    const anthropic: EndpointConfig = { baseUrl: "https://api.example.com/anthropic", protocol: "anthropic", apiKey: "sk-test" };
    const reply = {
        type: "message",
        role: "assistant",
        content: [
            { type: "text", text: "Checking." },
            { type: "tool_use", id: "toolu_1", name: "get_weather", input: { city: "Paris" } },
        ],
        stop_reason: "tool_use",
    };
    const server = serverAnswering(200, reply);
    const thinking: Model = { id: "kimi-k3", label: "Kimi K3", reasoning: { mode: "inherit", thinking: true, budgetTokens: 2048 } };
    expect(await smokeTestToolCalls(anthropic, thinking, { fetchImpl: server.fetchImpl })).toEqual({ kind: "verified" });
    expect(server.sent[0]?.url).toBe("https://api.example.com/anthropic/v1/messages");
    // Thinking takes the default temperature and a cap above its budget.
    expect(server.sent[0]?.body).toMatchObject({ thinking: { type: "enabled", budget_tokens: 2048 }, tools: [expect.objectContaining({ name: "get_weather" })] });
    expect(server.sent[0]?.body).not.toHaveProperty("temperature");
    expect(Number(server.sent[0]?.body["max_tokens"])).toBeGreaterThan(2048);
    const prose = serverAnswering(200, { ...reply, content: [{ type: "text", text: "It is sunny." }], stop_reason: "end_turn" });
    expect(await smokeTestToolCalls(anthropic, { id: "m", label: "m" }, { fetchImpl: prose.fetchImpl })).toEqual({
        kind: "failed",
        reason: "answered in text without calling the tool: It is sunny.",
    });
    // Newer Claude models refuse a temperature, so the Messages test never sends one.
    expect(prose.sent[0]?.body).not.toHaveProperty("temperature");

    // Adaptive Claude models (4.6+/5.x) reject thinking.type.enabled and take adaptive + output_config.effort.
    const adaptive = serverAnswering(200, reply);
    const opus56: Model = { id: "claude-opus-5-6", label: "Claude Opus 5.6", reasoning: { mode: "inherit", thinking: true, defaultEffort: "high" } };
    expect(await smokeTestToolCalls(anthropic, opus56, { fetchImpl: adaptive.fetchImpl })).toEqual({ kind: "verified" });
    expect(adaptive.sent[0]?.body).toMatchObject({ thinking: { type: "adaptive" }, output_config: { effort: "high" } });
    expect(adaptive.sent[0]?.body).not.toHaveProperty("temperature");
});
