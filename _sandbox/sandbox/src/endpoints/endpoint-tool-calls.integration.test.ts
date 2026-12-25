import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { explainHarnessProfile } from "@intentic/sandbox-contract/models/harness/harness-profile";
import type { EndpointConfig } from "@intentic/sandbox-contract/schemas/capabilities";
import type { Model } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import type { EndpointCatalog } from "./endpoint-catalog.js";
import { BACKGROUND_TESTS_PER_ENDPOINT, createEndpointToolCalls, UNREACHABLE_BACKOFF_MS } from "./endpoint-tool-calls.js";

// A model server whose chat route answers per model: `calls` makes a proper get_weather call, `prose` answers in text,
// `down` is a 503. Every request is held until the test lets it go when `held` is set, so what runs at once is visible.

type Behaviour = "calls" | "prose" | "down";

const chatServer = (behaviour: (model: string) => Behaviour) => {
    const asked: string[] = [];
    let inFlight = 0;
    let mostAtOnce = 0;
    const releases: (() => void)[] = [];
    const state = { held: false };
    const fetchImpl: typeof fetch = Object.assign(
        async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
            const { model } = JSON.parse(String(init?.body));
            asked.push(model);
            inFlight += 1;
            mostAtOnce = Math.max(mostAtOnce, inFlight);
            if (state.held) {
                await new Promise<void>((resolve) => releases.push(resolve));
            }
            inFlight -= 1;
            const kind = behaviour(model);
            if (kind === "down") {
                return new Response(JSON.stringify({ error: "Loading model" }), { status: 503 });
            }
            const message =
                kind === "calls"
                    ? { content: null, tool_calls: [{ id: "1", type: "function", function: { name: "get_weather", arguments: `{"city":"Paris"}` } }] }
                    : { content: "It is sunny in Paris." };
            return Response.json({ choices: [{ message: { role: "assistant", ...message }, finish_reason: "stop" }] });
        },
        { preconnect: () => undefined },
    );
    return { asked, fetchImpl, state, mostAtOnce: () => mostAtOnce, release: () => releases.splice(0).forEach((release) => release()) };
};

// The catalog below the tool-call layer, listing whatever `rows` holds now.
const listing = (rows: { current: Model[] }): EndpointCatalog => ({
    models: async () => ({ models: rows.current, default: rows.current[0]?.id ?? "" }),
    voices: async () => [],
    forget: async () => undefined,
});

const config: EndpointConfig = { baseUrl: "http://host.docker.internal:11434/v1", protocol: "openai" };
const rowsOf = (...ids: string[]): Model[] => ids.map((id) => ({ id, label: id }));

const setup = async (behaviour: (model: string) => Behaviour, ids: string[], dir?: string) => {
    const server = chatServer(behaviour);
    const persistDir = dir ?? (await mkdtemp(join(tmpdir(), "tool-calls-")));
    const service = createEndpointToolCalls(persistDir, { fetchImpl: server.fetchImpl });
    const rows = { current: rowsOf(...ids) };
    return { server, service, rows, persistDir, catalog: service.watch(listing(rows)) };
};

test("a read answers at once, tests each untested model in the background, and stamps the verdicts after", async () => {
    const { server, service, catalog } = await setup((model) => (model === "gemma3:4b" ? "prose" : "calls"), ["qwen3:8b", "gemma3:4b"]);
    server.state.held = true;
    const first = await catalog.models("ollama", config);
    // Nothing waited: the rows come back untested while the test is still out.
    expect(first.models.map((row) => row.toolCalls)).toEqual([undefined, undefined]);
    expect((await service.read("ollama")).checks).toEqual([
        { model: "qwen3:8b", testing: "now" },
        { model: "gemma3:4b", testing: "queued" },
    ]);
    server.state.held = false;
    server.release();
    await service.idle("ollama");
    const after = await catalog.models("ollama", config);
    expect(Object.fromEntries(after.models.map((row) => [row.id, row.toolCalls]))).toEqual({ "qwen3:8b": "verified", "gemma3:4b": "failed" });
    const checks = (await service.read("ollama")).checks;
    expect(checks.find((check) => check.model === "gemma3:4b")).toMatchObject({
        verdict: "failed",
        reason: "answered in text without calling the tool: It is sunny in Paris.",
    });
});

test("one endpoint never runs two tests at once, while two endpoints run side by side", async () => {
    const { server, service } = await setup(() => "calls", []);
    server.state.held = true;
    const left = service.watch(listing({ current: rowsOf("a", "b", "c") }));
    const right = service.watch(listing({ current: rowsOf("d", "e") }));
    await left.models("left", config);
    await right.models("right", { ...config, baseUrl: "http://127.0.0.1:8080/v1" });
    await new Promise((resolve) => setTimeout(resolve, 10));
    // One out per endpoint: a single-slot server keeps its prompt cache.
    expect(server.mostAtOnce()).toBe(2);
    expect(server.asked.toSorted()).toEqual(["a", "d"]);
    server.state.held = false;
    server.release();
    await Promise.all([service.idle("left"), service.idle("right")]);
    expect(server.asked.toSorted()).toEqual(["a", "b", "c", "d", "e"]);
    expect(server.mostAtOnce()).toBe(2);
});

test("a verdict is asked once: later reads, and a restarted daemon, reuse it", async () => {
    const { server, service, catalog, persistDir } = await setup(() => "calls", ["qwen3:8b"]);
    await catalog.models("ollama", config);
    await service.idle("ollama");
    await catalog.models("ollama", config);
    await catalog.models("ollama", config);
    await service.idle("ollama");
    expect(server.asked).toEqual(["qwen3:8b"]);
    const restarted = await setup(() => "prose", ["qwen3:8b"], persistDir);
    const read = await restarted.catalog.models("ollama", config);
    await restarted.service.idle("ollama");
    expect(read.models[0]?.toolCalls).toBe("verified");
    expect(restarted.server.asked).toEqual([]);
});

test("a changed model list, server or Reasoning field tests the endpoint again; a server gone quiet does not", async () => {
    const { server, service, catalog, rows } = await setup(() => "calls", ["qwen3:8b"]);
    await catalog.models("ollama", config);
    await service.idle("ollama");
    rows.current = rowsOf("qwen3:8b", "llama3.2");
    await catalog.models("ollama", config);
    await service.idle("ollama");
    expect(server.asked).toEqual(["qwen3:8b", "qwen3:8b", "llama3.2"]);
    await catalog.models("ollama", { ...config, reasoning: `{"thinking": false}` });
    await service.idle("ollama");
    expect(server.asked).toHaveLength(5);
    // An empty list is the server not answering, which keeps what is known.
    rows.current = [];
    await catalog.models("ollama", { ...config, reasoning: `{"thinking": false}` });
    rows.current = rowsOf("qwen3:8b", "llama3.2");
    const back = await catalog.models("ollama", { ...config, reasoning: `{"thinking": false}` });
    await service.idle("ollama");
    expect(server.asked).toHaveLength(5);
    expect(back.models.map((row) => row.toolCalls)).toEqual(["verified", "verified"]);
});

test("helper-only rows and rows past the background cap are left untested", async () => {
    const ids = Array.from({ length: BACKGROUND_TESTS_PER_ENDPOINT + 2 }, (_, index) => `model-${String(index).padStart(2, "0")}`);
    const { server, service, catalog, rows } = await setup(() => "calls", ids);
    rows.current = [{ id: "tiny", label: "tiny", helperOnly: "no-tool-calls" }, ...rowsOf(...ids)];
    await catalog.models("vendor", config);
    await service.idle("vendor");
    expect(server.asked).not.toContain("tiny");
    expect(server.asked).toEqual(ids.slice(0, BACKGROUND_TESTS_PER_ENDPOINT));
});

test("a press jumps the background queue and re-tests a model that already has a verdict", async () => {
    const { server, service, catalog, rows } = await setup(() => "calls", ["a", "b", "c"]);
    server.state.held = true;
    await catalog.models("ollama", config);
    const pressed = await service.test("ollama", config, rows.current[2] ?? { id: "c", label: "c" });
    expect(pressed.checks).toEqual([
        { model: "a", testing: "now" },
        { model: "c", testing: "queued" },
        { model: "b", testing: "queued" },
    ]);
    server.state.held = false;
    server.release();
    await service.idle("ollama");
    expect(server.asked).toEqual(["a", "c", "b"]);
    await service.test("ollama", config, { id: "a", label: "a" });
    await service.idle("ollama");
    expect(server.asked).toEqual(["a", "c", "b", "a"]);
});

test("a server that cannot be reached keeps no verdict and holds the background off, and a press still tries", async () => {
    let now = 1_000_000;
    const server = chatServer(() => "down");
    const service = createEndpointToolCalls(await mkdtemp(join(tmpdir(), "tool-calls-")), { fetchImpl: server.fetchImpl, now: () => now });
    const catalog = service.watch(listing({ current: rowsOf("a", "b", "c") }));
    const read = await catalog.models("ollama", config);
    await service.idle("ollama");
    // One request, not one per model.
    expect(server.asked).toEqual(["a"]);
    expect(read.models.every((row) => row.toolCalls === undefined)).toBe(true);
    expect((await service.read("ollama")).checks).toEqual([{ model: "a", reason: "HTTP 503: Loading model" }]);
    await catalog.models("ollama", config);
    await service.idle("ollama");
    expect(server.asked).toEqual(["a"]);
    await service.test("ollama", config, { id: "b", label: "b" });
    await service.idle("ollama");
    expect(server.asked).toEqual(["a", "b"]);
    now += UNREACHABLE_BACKOFF_MS;
    await catalog.models("ollama", config);
    await service.idle("ollama");
    expect(server.asked).toEqual(["a", "b", "a"]);
});

// The verdict is what a turn's profile reads off the row: a hosted endpoint's model that failed runs Lean.
test("a hosted model that failed carries the verdict a turn resolves to Lean", async () => {
    const { service, catalog } = await setup(() => "prose", ["weak-model"]);
    const hosted: EndpointConfig = { baseUrl: "https://gateway.example.com/v1", protocol: "openai" };
    await catalog.models("gateway", hosted);
    await service.idle("gateway");
    const [row] = (await catalog.models("gateway", hosted)).models;
    expect(row?.toolCalls).toBe("failed");
    expect(explainHarnessProfile({ endpoint: { baseUrl: hosted.baseUrl }, toolCalls: row?.toolCalls })).toEqual({ profile: "lean", reason: "tool-calls-failed" });
});

test("an HTTP 400 API usage limit holds off after one request and never marks models failed or demotes them to Lean", async () => {
    const asked: string[] = [];
    const fetchImpl: typeof fetch = Object.assign(
        async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
            asked.push(String(JSON.parse(String(init?.body)).model));
            return new Response(
                JSON.stringify({
                    type: "error",
                    error: { type: "invalid_request_error", message: "You have reached your specified API usage limits. You will regain access on 2027-01-01 at 00:00 UTC." },
                }),
                { status: 400, headers: { "content-type": "application/json" } },
            );
        },
        { preconnect: () => undefined },
    );
    const service = createEndpointToolCalls(await mkdtemp(join(tmpdir(), "tool-calls-")), { fetchImpl });
    const anthropic: EndpointConfig = { baseUrl: "https://api.anthropic.com", protocol: "anthropic", apiKey: "test-key" };
    const catalog = service.watch(listing({ current: rowsOf("claude-opus-5-6", "claude-sonnet-5-6") }));
    await catalog.models("anthropic", anthropic);
    await service.idle("anthropic");
    expect(asked).toEqual(["claude-opus-5-6"]);
    const after = await catalog.models("anthropic", anthropic);
    expect(after.models.every((row) => row.toolCalls === undefined)).toBe(true);
    expect(explainHarnessProfile({ endpoint: { baseUrl: anthropic.baseUrl }, toolCalls: after.models[0]?.toolCalls })).toEqual({
        profile: "standard",
        reason: "endpoint",
    });
});
