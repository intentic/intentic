import { LEAN_MINIMUM_WINDOW } from "@intentic/sandbox-contract/models/harness/harness-profile";
import type { ResolvedReasoning } from "@intentic/sandbox-contract/schemas/endpoint-reasoning";
import { LOCAL_FIRST_TOKEN_MS } from "../../agent/run/decide/turn-timeouts.js";
import { opt } from "../../opt.js";
import { type PiEndpointTurn, type PiServer, piCompaction, piLiteral, piModelsJson, piServerOf, piSettingsJson } from "./pi-endpoint.js";

// The config a turn's Pi is pointed at the endpoint with: models.json and settings.json as the daemon renders them.

const OLLAMA = { baseUrl: "http://host.docker.internal:11434", protocol: "openai" } as const;

const turnOf = (server: PiServer, reasoning?: ResolvedReasoning, extra: Partial<PiEndpointTurn> = {}): PiEndpointTurn => ({
    config: OLLAMA,
    row: { id: "qwen3.5:9b", label: "Qwen 3.5 9B", contextWindow: 32_768, ...opt("reasoning", reasoning) },
    server,
    profile: "lean",
    ...extra,
});

// A declared profile on the default mode, which sends an effort as any route does.
const inherit = (fields: Omit<ResolvedReasoning, "mode">): ResolvedReasoning => ({ mode: "inherit", ...fields });

// The one model the turn's provider holds.
const modelOf = (turn: PiEndpointTurn) => {
    const provider = piModelsJson(turn).providers.intentic;
    const [model] = provider?.models ?? [];
    return { provider, model };
};

test("an Ollama model is the endpoint's one provider, its id as the server lists it, the local flags said outright", () => {
    const { provider, model } = modelOf(turnOf({ kind: "ollama" }));
    expect(provider).toMatchObject({ baseUrl: "http://host.docker.internal:11434/v1", api: "openai-completions", apiKey: "intentic-no-key" });
    expect(model).toEqual({
        id: "qwen3.5:9b",
        name: "Qwen 3.5 9B",
        reasoning: false,
        compat: { supportsDeveloperRole: false, supportsReasoningEffort: false, supportsStore: false, maxTokensField: "max_tokens" },
        input: ["text"],
        contextWindow: 32_768,
        // A quarter of the window under lean, which compacts at 75%.
        maxTokens: 8_192,
    });
});

test("a hosted API is left to Pi's own detection from its URL", () => {
    const { provider, model } = modelOf(turnOf({ kind: "hosted" }, undefined, { config: { baseUrl: "https://api.example.com/v1", protocol: "openai", apiKey: "sk-1" } }));
    expect(provider).toMatchObject({ baseUrl: "https://api.example.com/v1", apiKey: "sk-1" });
    expect(model?.compat).toEqual({});
});

// What the endpoint's declared reasoning profile, or a template that takes enable_thinking, comes out as.
test.each<[string, PiServer, ResolvedReasoning | undefined, object]>([
    [
        "a llama.cpp template that takes enable_thinking is driven as Pi's llama.cpp provider drives it",
        { kind: "llamacpp", templateThinking: true },
        undefined,
        {
            reasoning: true,
            thinkingLevelMap: { off: "off", minimal: null, low: null, medium: "medium", high: null, xhigh: null },
            compat: { thinkingFormat: "qwen-chat-template", supportsUsageInStreaming: true, supportsStrictMode: false },
        },
    ],
    ["omit sends no effort, even for a model badged as reasoning", { kind: "ollama" }, { mode: "omit" }, { reasoning: false, compat: { supportsReasoningEffort: false } }],
    [
        "declared efforts are sent as reasoning_effort, every other level unsupported",
        { kind: "local" },
        inherit({ allowedEfforts: ["low", "high"] }),
        {
            reasoning: true,
            thinkingLevelMap: { minimal: null, low: "low", medium: null, high: "high", xhigh: null, max: null },
            compat: { supportsReasoningEffort: true },
        },
    ],
    [
        "thinking rides Pi's chat-template kwargs as enable_thinking",
        { kind: "ollama" },
        inherit({ thinking: false }),
        { reasoning: true, compat: { thinkingFormat: "chat-template", chatTemplateKwargs: { enable_thinking: false } } },
    ],
    [
        "scalar template arguments on a thinking template keep Pi's level driving enable_thinking",
        { kind: "llamacpp", templateThinking: true },
        inherit({ templateArgs: { reasoning_budget: 512 } }),
        { compat: { thinkingFormat: "chat-template", chatTemplateKwargs: { enable_thinking: { $var: "thinking.enabled" }, reasoning_budget: 512 } } },
    ],
])("%s", (_title, server, reasoning, expected) => {
    const turn = turnOf(server, reasoning);
    expect(modelOf({ ...turn, row: { ...turn.row, badges: ["reasoning"] } }).model).toMatchObject(expected);
});

test("nested template arguments, or arguments beside an effort list, go whole in the request body", () => {
    const nested = modelOf(turnOf({ kind: "local" }, inherit({ templateArgs: { tools: { strict: false } } }))).model;
    expect(nested?.samplingParams).toEqual({ chat_template_kwargs: { tools: { strict: false } } });
    expect(nested?.compat).not.toHaveProperty("thinkingFormat");
    const beside = modelOf(turnOf({ kind: "local" }, inherit({ allowedEfforts: ["low"], templateArgs: { a: 1 } }))).model;
    expect(beside?.samplingParams).toEqual({ chat_template_kwargs: { a: 1 } });
});

test("an Anthropic-protocol endpoint is spoken to in Messages, at its base with no version path", () => {
    const turn = turnOf({ kind: "local" }, inherit({ thinking: true }), { config: { baseUrl: "http://127.0.0.1:8080/v1", protocol: "anthropic" } });
    const { provider, model } = modelOf(turn);
    expect(provider).toMatchObject({ baseUrl: "http://127.0.0.1:8080", api: "anthropic-messages" });
    expect(model?.reasoning).toBe(true);
    expect(model?.compat).toEqual({ supportsLongCacheRetention: false, supportsEagerToolInputStreaming: false, supportsCacheControlOnTools: false });
});

test("the owner's key and headers are literals to Pi, never a variable or a command", () => {
    expect(piLiteral("a$b")).toBe("a$$b");
    expect(piLiteral("!rm -rf")).toBe("$!rm -rf");
    const { provider } = modelOf(turnOf({ kind: "local" }, undefined, { config: { ...OLLAMA, apiKey: "!key$1", headers: "X-Tenant: $acme" } }));
    expect(provider).toMatchObject({ apiKey: "$!key$$1", headers: { "X-Tenant": "$$acme" } });
});

test("compaction leaves the profile's share free and keeps at most a fifth verbatim; a large window keeps Pi's defaults", () => {
    expect(piCompaction(32_768, "lean")).toEqual({ enabled: true, reserveTokens: 8_192, keepRecentTokens: 6_553 });
    expect(piCompaction(200_000, "strong")).toEqual({ enabled: true, reserveTokens: 16_384, keepRecentTokens: 20_000 });
});

test("settings start Pi on the model, quietly, and on local timeouts wait as long for a first token as every loop does", () => {
    const settings = piSettingsJson(turnOf({ kind: "ollama" }, undefined, { timeouts: "local" }));
    expect(settings).toMatchObject({
        defaultProvider: "intentic",
        defaultModel: "qwen3.5:9b",
        quietStartup: true,
        cacheWarming: "off",
        defaultProjectTrust: "never",
        httpIdleTimeoutMs: LOCAL_FIRST_TOKEN_MS,
        retry: { provider: { timeoutMs: LOCAL_FIRST_TOKEN_MS } },
    });
    expect(piSettingsJson(turnOf({ kind: "hosted" }, undefined, { profile: "standard" }))).not.toHaveProperty("httpIdleTimeoutMs");
});

test("a lean model with no published window is measured against the smallest one a lean turn is sent to", () => {
    expect(modelOf(turnOf({ kind: "ollama" }, undefined, { row: { id: "q", label: "Q" } })).model?.contextWindow).toBe(LEAN_MINIMUM_WINDOW);
});

test("a hosted Claude model keeps Pi's default window, reasons, and declares adaptive thinking for 4.6+ / 5.x", () => {
    const config = { baseUrl: "https://api.anthropic.com", protocol: "anthropic", apiKey: "sk-1" } as const;
    const opus56 = modelOf(turnOf({ kind: "hosted" }, undefined, { config, row: { id: "claude-opus-5-6", label: "Claude Opus 5.6" } })).model;
    expect(opus56).not.toHaveProperty("contextWindow");
    expect(opus56).not.toHaveProperty("maxTokens");
    expect(opus56).toMatchObject({
        reasoning: true,
        thinkingLevelMap: { xhigh: "xhigh", max: "max" },
        compat: { forceAdaptiveThinking: true, supportsTemperature: false },
    });

    const opus46 = modelOf(turnOf({ kind: "hosted" }, undefined, { config, row: { id: "claude-opus-4-6", label: "Claude Opus 4.6" } })).model;
    expect(opus46).toMatchObject({
        reasoning: true,
        thinkingLevelMap: { max: "max" },
        compat: { forceAdaptiveThinking: true },
    });
    expect(opus46?.compat).not.toHaveProperty("supportsTemperature");

    // 4.5 and older only support budget-based thinking, never adaptive.
    const opus45 = modelOf(turnOf({ kind: "hosted" }, undefined, { config, row: { id: "claude-opus-4-5-20251101", label: "Claude Opus 4.5" } })).model;
    expect(opus45?.reasoning).toBe(true);
    expect(opus45?.compat).toEqual({});
    expect(opus45).not.toHaveProperty("thinkingLevelMap");

    // Explicit reasoning settings override the defaults on Messages too.
    const off = modelOf(turnOf({ kind: "hosted" }, undefined, { config, row: { id: "claude-opus-5-6", label: "Opus", reasoning: inherit({ thinking: false }) } })).model;
    expect(off?.reasoning).toBe(false);
    expect(off?.compat).toEqual({ supportsTemperature: false });
    expect(off).not.toHaveProperty("thinkingLevelMap");

    const omitted = modelOf(turnOf({ kind: "hosted" }, undefined, { config, row: { id: "claude-opus-5-6", label: "Opus", reasoning: { mode: "omit" } } })).model;
    expect(omitted?.reasoning).toBe(false);
    expect(omitted?.compat).toEqual({ supportsTemperature: false });

    const narrowed = modelOf(
        turnOf({ kind: "hosted" }, undefined, { config, row: { id: "claude-opus-5-6", label: "Opus", reasoning: inherit({ allowedEfforts: ["low", "high"] }) } }),
    ).model;
    expect(narrowed).toMatchObject({
        reasoning: true,
        thinkingLevelMap: { minimal: null, low: "low", medium: null, high: "high", xhigh: null, max: null },
        compat: { forceAdaptiveThinking: true, supportsTemperature: false },
    });
});

// A fetch that answers /props with `body`, or refuses when none is given; records what it was asked.
const propsFetch = (body?: object) => {
    const asked: string[] = [];
    const fetchImpl = async (url: string | URL | Request): Promise<Response> => {
        asked.push(String(url));
        return body === undefined ? new Response("not found", { status: 404 }) : Response.json(body);
    };
    // SAFETY: piServerOf calls fetch with a URL string and an init, which this stand-in takes.
    return { asked, fetchImpl: fetchImpl as typeof fetch };
};

test("which program serves the model: the catalog's word first, a hosted API never asked, a local server asked for /props", async () => {
    const quiet = propsFetch();
    await expect(piServerOf(OLLAMA, { servedBy: "ollama" }, false, quiet.fetchImpl)).resolves.toEqual({ kind: "ollama" });
    await expect(piServerOf({ baseUrl: "https://api.example.com", protocol: "openai" }, {}, false, quiet.fetchImpl)).resolves.toEqual({ kind: "hosted" });
    expect(quiet.asked).toEqual([]);

    const llama = propsFetch({ chat_template: "{% if enable_thinking %}<think>{% endif %}" });
    await expect(piServerOf({ baseUrl: "http://127.0.0.1:8080/v1", protocol: "openai" }, {}, false, llama.fetchImpl)).resolves.toEqual({
        kind: "llamacpp",
        templateThinking: true,
    });
    expect(llama.asked).toEqual(["http://127.0.0.1:8080/props"]);

    await expect(piServerOf({ baseUrl: "http://127.0.0.1:8000", protocol: "openai" }, {}, false, quiet.fetchImpl)).resolves.toEqual({ kind: "local" });
    // The sandbox's own server is llama.cpp even where /props did not answer.
    await expect(piServerOf({ baseUrl: "http://127.0.0.1:8000", protocol: "openai" }, {}, true, quiet.fetchImpl)).resolves.toEqual({ kind: "llamacpp" });
});

test("Pi receives DeepSeek Flash's advertised vision and reasoning capabilities", () => {
    const turn = turnOf({ kind: "hosted" }, undefined, {
        config: { baseUrl: "https://api.deepseek.com/v1", protocol: "openai" },
        row: { id: "deepseek-flash", label: "DeepSeek Flash", contextWindow: 1_048_576, acceptsImages: true, badges: ["reasoning"], efforts: ["low", "high", "max"] },
    });
    expect(modelOf(turn).model).toMatchObject({
        input: ["text", "image"],
        reasoning: true,
        contextWindow: 1_048_576,
        thinkingLevelMap: { minimal: null, low: "low", medium: null, high: "high", xhigh: null, max: "max" },
    });
    const off = modelOf({ ...turn, row: { ...turn.row, reasoning: { mode: "omit" } } });
    expect(off.model?.reasoning).toBe(false);
    expect(off.model?.thinkingLevelMap).toBeUndefined();
});

// Pi's Chat Completions client sends a `store` Mistral refuses; its Mistral one adds the version path itself.
test("Pi speaks Mistral's own protocol to a Mistral key, thinking switched off where the model lets it be", () => {
    const row = { id: "mistral-large-4-0", label: "mistral-large-4-0", contextWindow: 1_048_576, acceptsImages: true, badges: ["reasoning"], efforts: ["low", "medium", "high"] } as const;
    const mistral = (over: Partial<PiEndpointTurn["row"]>) =>
        modelOf(turnOf({ kind: "hosted" }, undefined, { config: { baseUrl: "https://api.mistral.ai/v1", protocol: "openai", apiKey: "sk-1" }, row: { ...row, badges: [...row.badges], efforts: [...row.efforts], ...over } }));
    const large = mistral({});
    expect(large.provider).toMatchObject({ api: "mistral-conversations", baseUrl: "https://api.mistral.ai", apiKey: "sk-1" });
    expect(large.model).toMatchObject({
        reasoning: true,
        thinkingLevelMap: { off: null, minimal: null, low: "low", medium: "medium", high: "high", xhigh: null, max: null },
        compat: {},
        input: ["text", "image"],
    });
    // A second name for a model takes that model's levels.
    expect(mistral({ id: "mistral-small-latest", foldedInto: "mistral-small-2603", efforts: ["high"] }).model?.thinkingLevelMap).toMatchObject({ off: "none", low: null, high: "high" });
    // With no level to send, Pi would ask for a mode Mistral has retired: told it does not reason, it asks for nothing.
    for (const plain of [mistral({ id: "ministral-8b-2512", badges: [], efforts: [] }), mistral({ reasoning: { mode: "omit" } })]) {
        expect(plain.model).toMatchObject({ reasoning: false });
        expect(plain.model).not.toHaveProperty("thinkingLevelMap");
    }
});
