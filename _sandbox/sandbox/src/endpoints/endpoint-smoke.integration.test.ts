import type { EndpointConfig } from "@intentic/sandbox-contract/schemas/capabilities";
import type { Model } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { refusedFetchError } from "@intentic/testing/real-failures";
import { smokeTestToolCalls } from "./endpoint-smoke.js";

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
    expect(await smokeTestToolCalls(local, qwen, server.fetchImpl)).toEqual({ kind: "verified" });
    expect(server.sent[0]?.url).toBe("http://host.docker.internal:11434/v1/chat/completions");
    // Auto, as a turn sends it (a forced choice passes a model that fails every turn), and no window: Ollama reloads a
    // model asked for at another one.
    for (const absent of ["tool_choice", "options", "num_ctx"]) {
        expect(server.sent[0]?.body).not.toHaveProperty(absent);
    }
});

test.each([
    ["answered in text without calling the tool", chatReply({ content: "I can't check live weather, but Paris is usually mild." })],
    ["wrote the call as text", chatReply({ content: `<tool_call>\n{"name": "get_weather", "arguments": {"city": "Paris"}}\n</tool_call>` })],
    ["wrote the call as text", chatReply({ content: `{"name": "get_weather", "parameters": {"city": "Paris"}}` })],
    ["wrote the call as text", chatReply({ content: "[TOOL_CALLS] get_weather" })],
    ["arguments that are not JSON", chatReply(toolCall("get_weather", `{"city": "Par`))],
    ["without the required city", chatReply(toolCall("get_weather", `{"town": "Paris"}`))],
    ["called search instead", chatReply(toolCall("search", `{}`))],
    ["used all 1024 tokens", chatReply({ content: "Let me think about which tool fits best here" }, "length")],
    ["something other than a chat reply", { ok: true }],
])("a reply that %s fails the model", async (reason, reply) => {
    expect(await smokeTestToolCalls(local, qwen, serverAnswering(200, reply).fetchImpl)).toEqual({ kind: "failed", reason: expect.stringContaining(reason) });
});

test.each([
    { error: { message: "registry.ollama.ai/library/gemma3:4b does not support tools", type: "api_error" } },
    { object: "error", message: `"auto" tool choice requires --enable-auto-tool-choice and --tool-call-parser to be set` },
])("a server refusing the request with tools is a verdict on the model: %j", async (body) => {
    expect(await smokeTestToolCalls(local, qwen, serverAnswering(400, body).fetchImpl)).toMatchObject({ kind: "failed", reason: expect.stringMatching(/^HTTP 400: .*tool/) });
});

// A verdict demotes every chat on the model to Lean, so nothing about the account or the server's moment may reach one.
// Account spend limits and low-credit refusals arrive as HTTP 400 on Anthropic's Messages API.
test.each([
    ...[503, 529, 429, 402, 401].map((status) => [status, "loading model"] as const),
    [400, "You have reached your specified API usage limits. You will regain access on 2027-01-01 at 00:00 UTC."],
    [400, "Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits."],
] as const)("HTTP %i '%s' says nothing about the model", async (status, message) => {
    expect((await smokeTestToolCalls(local, qwen, serverAnswering(status, { error: { message } }).fetchImpl)).kind).toBe("unreachable");
});

test("a server that is down or never answers says nothing about the model", async () => {
    for (const error of [await refusedFetchError(), new DOMException("The operation timed out.", "TimeoutError")]) {
        const failing = fakeFetch(async () => {
            throw error;
        });
        expect((await smokeTestToolCalls(local, qwen, failing)).kind).toBe("unreachable");
    }
});

test("the endpoint's reasoning profile is honoured: its default effort and template arguments go, omit sends none", async () => {
    const server = serverAnswering(200, chatReply(toolCall("get_weather", `{"city": "Paris"}`)));
    const profiled: Model = { ...qwen, reasoning: { mode: "inherit", allowedEfforts: ["low", "high"], defaultEffort: "low", thinking: false } };
    await smokeTestToolCalls(local, profiled, server.fetchImpl);
    expect(server.sent[0]?.body).toMatchObject({ reasoning_effort: "low", chat_template_kwargs: { enable_thinking: false } });
    await smokeTestToolCalls(local, { ...qwen, reasoning: { mode: "omit" } }, server.fetchImpl);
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
    expect(await smokeTestToolCalls(anthropic, thinking, server.fetchImpl)).toEqual({ kind: "verified" });
    expect(server.sent[0]?.url).toBe("https://api.example.com/anthropic/v1/messages");
    // Thinking takes the default temperature and a cap above its budget.
    expect(server.sent[0]?.body).toMatchObject({ thinking: { type: "enabled", budget_tokens: 2048 }, tools: [expect.objectContaining({ name: "get_weather" })] });
    expect(server.sent[0]?.body).not.toHaveProperty("temperature");
    expect(Number(server.sent[0]?.body["max_tokens"])).toBeGreaterThan(2048);
    // Adaptive Claude models (4.6+/5.x) reject thinking.type.enabled and take adaptive + output_config.effort.
    const adaptive = serverAnswering(200, reply);
    const opus56: Model = { id: "claude-opus-5-6", label: "Claude Opus 5.6", reasoning: { mode: "inherit", thinking: true, defaultEffort: "high" } };
    expect(await smokeTestToolCalls(anthropic, opus56, adaptive.fetchImpl)).toEqual({ kind: "verified" });
    expect(adaptive.sent[0]?.body).toMatchObject({ thinking: { type: "adaptive" }, output_config: { effort: "high" } });
    expect(adaptive.sent[0]?.body).not.toHaveProperty("temperature");
});
