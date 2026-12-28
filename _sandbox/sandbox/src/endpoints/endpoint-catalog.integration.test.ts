import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LOCAL_MODEL_INSTANT } from "@intentic/sandbox-contract/schemas/capabilities";
import { z } from "zod";
import { createEndpointCatalog } from "./endpoint-catalog.js";

// props undefined means a server with no /props route (every non-llama.cpp gateway); it 404s like the real one instead
// of answering.
interface Row {
    readonly id: string;
    readonly display_name?: string;
    readonly max_model_len?: number;
    readonly owned_by?: string;
    readonly architecture?: { readonly output_modalities: readonly string[] };
}
const catalogOf = async (data: readonly Row[], props?: unknown, baseUrl = "http://127.0.0.1:40100/v1") => {
    const dir = await mkdtemp(join(tmpdir(), "endpoint-catalog-"));
    const fetchImpl = (async (url: string) => {
        if (String(url).endsWith("/props")) {
            return props === undefined
                ? new Response("not found", { status: 404 })
                : new Response(JSON.stringify(props), { headers: { "content-type": "application/json" } });
        }
        return new Response(JSON.stringify({ data }), { headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;
    return createEndpointCatalog(dir, fetchImpl).models("local", { baseUrl, protocol: "openai" });
};

test("a row is labelled by the model, not by where its weights sit, and its id is never rewritten", async () => {
    const weights = "/work/.intentic/local/cache/models/Qwen3.8-27B-UD-Q4_K_M.gguf";
    const catalog = await catalogOf([{ id: weights }, { id: "qwen3-coder", display_name: "Qwen3 Coder" }, { id: "gpt-4o-mini" }]);
    // The id is what a turn dials; a server that publishes no window says nothing, and nothing is invented for it.
    expect(catalog.models.toSorted((left, right) => left.label.localeCompare(right.label))).toEqual([
        { id: "gpt-4o-mini", label: "gpt-4o-mini" },
        { id: "qwen3-coder", label: "Qwen3 Coder" },
        { id: weights, label: "Qwen3.8-27B-UD-Q4_K_M" },
    ]);
});

test("a Gemini key opens on the model a free key may use, not on the agents Google lists first", async () => {
    const listed = [{ id: "models/antigravity-preview-09-2026" }, { id: "models/gemini-4-neon" }, { id: "models/gemini-3.5-flash-lite" }, { id: "models/imagen-4.0-generate-001" }];
    const google = "https://generativelanguage.googleapis.com/v1beta/openai";
    const catalog = await catalogOf(listed, undefined, google);
    expect(catalog.default).toBe("models/gemini-3.5-flash-lite");
    // What writes no text stands beside the chat models, not among them.
    expect(catalog.others).toEqual([expect.objectContaining({ id: "models/imagen-4.0-generate-001", produces: ["image"] })]);
    // Not listed (retired, or renamed again): the head of the list, as for any other server.
    expect((await catalogOf(listed.slice(1, 2), undefined, google)).default).toBe("models/gemini-4-neon");
});

// A turn is refused by the window its server advertises, and one read off as larger than it is gets silently cut.
test("a row's own max_model_len beats the server-wide /props window, which stands for every row that names none", async () => {
    const catalog = await catalogOf([{ id: "big", max_model_len: 131_072 }, { id: "quiet" }], { default_generation_settings: { n_ctx: 32_768 } });
    expect(Object.fromEntries(catalog.models.map((model) => [model.id, [model.contextWindow, model.contextWindowSource]]))).toEqual({
        big: [131_072, "reported"],
        quiet: [32_768, "reported"],
    });
});

// Ollama and LM Studio say a model's window only on their own APIs, and choose it per model when they load it. A turn
// measured against nothing was silently cut at their few-thousand-token defaults, so a model not loaded yet is measured
// against what its server will give it: what the server says it will, or else the default, marked as assumed.
const jsonOf = (body: unknown): Response => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });

// A server answering its native routes: `routes` by path, and Ollama's /api/show by the model the request names.
const nativeFetch = (data: readonly { id: string }[], routes: Readonly<Record<string, unknown>>, shows: Readonly<Record<string, unknown>> = {}): typeof fetch =>
    Object.assign(
        async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
            const path = new URL(String(url)).pathname;
            if (path === "/api/show") {
                const show = shows[z.object({ model: z.string() }).parse(JSON.parse(String(init?.body))).model];
                return show === undefined ? new Response(JSON.stringify({ error: "model not found" }), { status: 404 }) : jsonOf(show);
            }
            if (path in routes) {
                return jsonOf(routes[path]);
            }
            return path === "/v1/models" ? jsonOf({ data }) : new Response("not found", { status: 404 });
        },
        { preconnect: () => undefined },
    );

const nativeCatalog = async (data: readonly { id: string }[], routes: Readonly<Record<string, unknown>>, shows: Readonly<Record<string, unknown>> = {}) => {
    const dir = await mkdtemp(join(tmpdir(), "endpoint-catalog-"));
    const catalog = await createEndpointCatalog(dir, nativeFetch(data, routes, shows)).models("host", {
        baseUrl: "http://host.docker.internal:11434/v1",
        protocol: "openai",
    });
    return Object.fromEntries(catalog.models.map(({ id, label: _label, ...window }) => [id, window]));
};

// /api/show as Ollama v0.40.21 answers it for a pulled model nobody configured: the Modelfile's parameters as text, the
// weights' own metadata, and no `serving_context_length`, since the window is only chosen at load.
const QWEN_SHOW = {
    parameters: 'stop                           "<|im_start|>"\nstop                           "<|im_end|>"',
    model_info: { "general.architecture": "qwen3", "qwen3.context_length": 40_960, "qwen3.embedding_length": 5_120 },
    capabilities: ["completion", "tools", "thinking"],
};

test("a window written into the model is what an unloaded one will get, and is reported", async () => {
    const windows = await nativeCatalog(
        [{ id: "qwen3:32b-intentic-32k" }, { id: "old-ollama:latest" }, { id: "greedy:latest" }, { id: "env-sized:latest" }],
        { "/api/ps": { models: [] } },
        {
            // A current Ollama says the window outright, already clamped.
            "qwen3:32b-intentic-32k": { ...QWEN_SHOW, parameters: `num_ctx                        32768\n${QWEN_SHOW.parameters}`, serving_context_length: 32_768 },
            // An older one only prints the Modelfile.
            "old-ollama:latest": { ...QWEN_SHOW, parameters: `${QWEN_SHOW.parameters}\nnum_ctx                        16384` },
            // A num_ctx above what the weights take is served clamped to them.
            "greedy:latest": { ...QWEN_SHOW, parameters: "num_ctx                        262144" },
            // OLLAMA_CONTEXT_LENGTH shows up the same way, with no Modelfile line.
            "env-sized:latest": { ...QWEN_SHOW, serving_context_length: 40_960 },
        },
    );
    expect(Object.fromEntries(Object.entries(windows).map(([id, row]) => [id, [row.contextWindow, row.contextWindowSource]]))).toEqual({
        "qwen3:32b-intentic-32k": [32_768, "reported"],
        "old-ollama:latest": [16_384, "reported"],
        "greedy:latest": [40_960, "reported"],
        "env-sized:latest": [40_960, "reported"],
    });
});

test("a loaded Ollama model's window is the one it runs with, and an unconfigured one's Ollama's default, said to be an assumption", async () => {
    const windows = await nativeCatalog(
        [{ id: "qwen3:32b" }, { id: "llama3.2:latest" }],
        { "/api/ps": { models: [{ name: "qwen3:32b", model: "qwen3:32b", size: 1, context_length: 8_192 }] } },
        { "qwen3:32b": { ...QWEN_SHOW, serving_context_length: 32_768 }, "llama3.2:latest": { model_info: { "general.architecture": "llama", "llama.context_length": 131_072 } } },
    );
    expect(windows).toEqual({
        "qwen3:32b": { contextWindow: 8_192, contextWindowSource: "reported", contextWindowMax: 40_960, servedBy: "ollama" },
        "llama3.2:latest": { contextWindow: 4_096, contextWindowSource: "assumed", contextWindowMax: 131_072, servedBy: "ollama" },
    });
});

test("nothing is assumed of a model Ollama's cloud runs, or of one it would not describe", async () => {
    const windows = await nativeCatalog(
        [{ id: "gpt-oss:120b-cloud" }, { id: "quiet:latest" }, { id: "tiny:latest" }],
        { "/api/ps": { models: [] } },
        {
            "gpt-oss:120b-cloud": { remote_host: "https://ollama.com:443", remote_model: "gpt-oss:120b", model_info: { "general.architecture": "gptoss", "gptoss.context_length": 131_072 } },
            // Weights trained under the default are served at their own length, not above it.
            "tiny:latest": { model_info: { "general.architecture": "bert", "bert.context_length": 2_048 } },
        },
    );
    expect(windows["gpt-oss:120b-cloud"]).toEqual({ contextWindow: 131_072, contextWindowSource: "reported", contextWindowMax: 131_072, servedBy: "ollama" });
    expect(windows["quiet:latest"]).toEqual({ servedBy: "ollama" });
    expect(windows["tiny:latest"]?.contextWindow).toBe(2_048);
});

test("LM Studio's loaded instance carries its window, and a model not loaded yet its default, capped at what it takes", async () => {
    const windows = await nativeCatalog([{ id: "google/gemma-4-26b-a4b" }, { id: "deepseek-r1" }, { id: "small-one" }], {
        "/api/v1/models": {
            models: [
                {
                    type: "llm",
                    key: "google/gemma-4-26b-a4b",
                    max_context_length: 131_072,
                    loaded_instances: [{ id: "google/gemma-4-26b-a4b", config: { context_length: 32_768 } }],
                },
                { type: "llm", key: "deepseek-r1", max_context_length: 65_536, loaded_instances: [] },
                { type: "llm", key: "small-one", max_context_length: 2_048, loaded_instances: [] },
            ],
        },
    });
    expect(windows).toEqual({
        "google/gemma-4-26b-a4b": { contextWindow: 32_768, contextWindowSource: "reported", contextWindowMax: 131_072, servedBy: "lmstudio" },
        "deepseek-r1": { contextWindow: 4_096, contextWindowSource: "assumed", contextWindowMax: 65_536, servedBy: "lmstudio" },
        "small-one": { contextWindow: 2_048, contextWindowSource: "assumed", contextWindowMax: 2_048, servedBy: "lmstudio" },
    });
});

// llama.cpp drops a turn's tools without a word when the template cannot call them, so a positive "no" marks the row;
// silence, or a shape nobody knows, does not, and leaves the other fact standing.
test.each([
    [{ default_generation_settings: { n_ctx: 32_768 }, chat_template_caps: { supports_tool_calls: false } }, { contextWindow: 32_768, contextWindowSource: "reported", helperOnly: "no-tool-calls" }],
    [{ chat_template_caps: { supports_tool_calls: true } }, {}],
    [{ default_generation_settings: { n_ctx: 16_384 }, chat_template_caps: "yes" }, { contextWindow: 16_384, contextWindowSource: "reported" }],
    [{ default_generation_settings: { n_ctx: "lots" }, chat_template_caps: { supports_tool_calls: false } }, { helperOnly: "no-tool-calls" }],
] as const)("/props answering %j", async (props, row) => {
    expect((await catalogOf([{ id: "qwen" }], props)).models).toEqual([{ id: "qwen", label: "qwen", ...row }]);
});

// The instant rung is sold as too small for a turn, so it is enforced like one that cannot call tools, whichever card
// serves the weights: llama-server lists them under the path it loaded.
test("the curated quick-jobs model is helper-only by its weights file, and a turn with no model named avoids it", async () => {
    const instant = `/work/.intentic/local/cache/models/${LOCAL_MODEL_INSTANT.id.split("/").at(-1)}`;
    const catalog = await catalogOf([{ id: instant }, { id: "/work/.intentic/local/cache/models/Qwen3.5-9B-Q4_K_M.gguf" }], {
        chat_template_caps: { supports_tool_calls: true },
    });
    expect(catalog.models.find((model) => model.id === instant)?.helperOnly).toBe("instant-tier");
    expect(catalog.default).toBe("/work/.intentic/local/cache/models/Qwen3.5-9B-Q4_K_M.gguf");
    // A server serving only helper-only rows still names one, which the turn's refusal then explains.
    expect((await catalogOf([{ id: instant }])).default).toBe(instant);
});

// (2026-12-22) A decision model answers typed questions and nothing else: listed as a chat model it was every chat's
// default on its card, and every message to it a 501.
test("a decision model is known by what its server says it gives back, and is no chat's default", async () => {
    const d1 = "/m/d1-2B-Q4_K_M.gguf";
    const catalog = await catalogOf([{ id: d1, owned_by: "llamacpp", architecture: { output_modalities: ["decisions"] } }], {
        default_generation_settings: { n_ctx: 2_048 },
        chat_template_caps: { supports_tool_calls: false },
    });
    expect(catalog).toEqual({
        models: [],
        others: [{ id: d1, label: "d1 2B", contextWindow: 2_048, contextWindowSource: "reported", produces: ["decisions"] }],
        default: "",
    });
});

test("llama.cpp's plain text is what it says of any model it has no other word for, so the name is asked too", async () => {
    const said = { owned_by: "llamacpp", architecture: { output_modalities: ["text"] } };
    const catalog = await catalogOf([
        { id: "/m/Qwen3.5-2B-Q4_K_M.gguf", ...said },
        { id: "/m/bge-reranker-v2-m3.gguf", ...said },
    ]);
    expect(catalog.models.map((model) => model.label)).toEqual(["Qwen3.5-2B-Q4_K_M"]);
    expect(catalog.others?.map((model) => model.produces)).toEqual([["rerank"]]);
});

test("a speech model's voices are asked for apart from the list, and are still known once the server is gone", async () => {
    const dir = await mkdtemp(join(tmpdir(), "endpoint-catalog-"));
    const config = { baseUrl: "https://openrouter.ai/api/v1", protocol: "openai" } as const;
    const rows = [
        { id: "hexgrad/kokoro-82m", architecture: { output_modalities: ["speech"] }, supported_voices: ["af_heart", "ef_dora"] },
        { id: "openai/gpt-6-luna", architecture: { output_modalities: ["text"] } },
    ];
    const serving = createEndpointCatalog(dir, nativeFetch([], { "/api/v1/models": { data: rows } }));
    const catalog = await serving.models("router", config);
    expect(catalog.others).toEqual([{ id: "hexgrad/kokoro-82m", label: "kokoro-82m", produces: ["speech"] }]);
    expect(await serving.voices("router", config, "hexgrad/kokoro-82m")).toEqual(["af_heart", "ef_dora"]);
    expect(await serving.voices("router", config, "openai/gpt-6-luna")).toEqual([]);
    const gone = createEndpointCatalog(dir, nativeFetch([], {}));
    expect(await gone.voices("router", config, "hexgrad/kokoro-82m")).toEqual(["af_heart", "ef_dora"]);
});

// An endpoint's Reasoning field reaches each row as its model's resolved profile, read from the config on every call
// rather than held with the probed list, so an edit to the field shows on the next read.
test("each row carries the profile its endpoint declares for it, and an edit reaches the next read", async () => {
    const catalog = createEndpointCatalog(await mkdtemp(join(tmpdir(), "endpoint-catalog-")), nativeFetch([{ id: "gpt-oss:20b" }, { id: "qwen3:32b" }], {}));
    const reasoningOf = async (reasoning: string) => {
        const { models } = await catalog.models("local", { baseUrl: "http://127.0.0.1:40100/v1", protocol: "openai", reasoning });
        return Object.fromEntries(models.map((model) => [model.id, model.reasoning]));
    };
    expect(await reasoningOf(`{"models": {"qwen3:32b": {"mode": "omit", "thinking": false}}}`)).toEqual({ "gpt-oss:20b": undefined, "qwen3:32b": { mode: "omit", thinking: false } });
    expect(await reasoningOf("")).toEqual({ "gpt-oss:20b": undefined, "qwen3:32b": undefined });
});

test("a DeepSeek key reads only its vendor catalog, preserving Pro and opening on Flash when available", async () => {
    const dir = await mkdtemp(join(tmpdir(), "deepseek-catalog-"));
    const config = { baseUrl: "https://api.deepseek.com/v1", protocol: "openai", apiKey: "fixture" } as const;
    const calls: [string, string | null][] = [];
    const pro = { id: "deepseek-v4-pro", name: "DeepSeek-V4-Pro", input_modalities: ["text"] };
    const flash = {
        id: "deepseek-flash",
        name: "DeepSeek-V4.1-Flash",
        context_window: 1_048_576,
        input_modalities: ["text", "image"],
        effort: { supported_levels: ["low", "high", "max"], default_level: "high" },
    };
    const fetchImpl = Object.assign(
        async (url: string | URL | Request, init?: RequestInit) => {
            calls.push([String(url), new Headers(init?.headers).get("authorization")]);
            return jsonOf({ data: [pro, flash] });
        },
        { preconnect: () => undefined },
    );
    const catalog = await createEndpointCatalog(dir, fetchImpl).models("work", config);
    expect(calls).toEqual([["https://api.deepseek.com/models", "Bearer fixture"]]);
    expect(catalog.default).toBe(flash.id);
    expect(catalog.models).toEqual([
        { id: pro.id, label: pro.name, acceptsImages: false },
        { id: flash.id, label: flash.name, contextWindow: 1_048_576, contextWindowSource: "reported", efforts: ["low", "high", "max"], badges: ["reasoning"], acceptsImages: true },
    ]);
    const limited = await catalogOf([{ id: pro.id }], undefined, "https://api.deepseek.com/");
    expect(limited).toEqual({ default: pro.id, models: [{ id: pro.id, label: pro.id }] });
});

test("DeepSeek keeps the last good catalog during an outage without sharing it with a new key", async () => {
    const dir = await mkdtemp(join(tmpdir(), "deepseek-outage-"));
    const config = { baseUrl: "https://api.deepseek.com", protocol: "openai", apiKey: "fixture" } as const;
    const listed = { id: "deepseek-flash", name: "Flash", context_window: "unknown", input_modalities: ["text", "image"], effort: null };
    const catalog = createEndpointCatalog(dir, nativeFetch([], { "/models": { data: [listed] } }));
    const first = await catalog.models("work", config);
    expect(first).toEqual({ default: listed.id, models: [{ id: listed.id, label: "Flash", acceptsImages: true }] });
    const offline = createEndpointCatalog(dir, nativeFetch([], {}));
    expect(await offline.models("work", config)).toEqual(first);
    expect(await offline.models("another", { ...config, apiKey: "other" })).toEqual({ default: "", models: [] });
});

// Mistral's own reading is mistral-models.ts's; this is what a chat's picker is handed of it.
test("a Mistral key reads its vendor's list, by any of its addresses, and opens on Large under the row a picker shows", async () => {
    const chat = { completion_chat: true, function_calling: true, reasoning: true, vision: true };
    const large = (id: string) => ({ id, name: "mistral-large-4-0", max_context_length: 1_048_576, capabilities: chat });
    const listed = [
        { id: "devstral-9-0", name: "devstral-9-0", max_context_length: 262_144, capabilities: { ...chat, reasoning: false } },
        large("mistral-large-latest"),
        large("mistral-large-4-0"),
        { id: "mistral-embed", name: "mistral-embed", max_context_length: 8_192, capabilities: { completion_chat: false } },
    ];
    const asked: string[] = [];
    const fetchImpl = Object.assign(
        async (url: string | URL | Request) => {
            asked.push(String(url));
            return jsonOf({ object: "list", data: listed });
        },
        { preconnect: () => undefined },
    );
    const read = async (baseUrl: string) =>
        createEndpointCatalog(await mkdtemp(join(tmpdir(), "mistral-catalog-")), fetchImpl).models("work", { baseUrl, protocol: "openai", apiKey: "fixture" });
    const catalog = await read("https://api.mistral.ai/v1");
    expect(catalog.default).toBe("mistral-large-4-0");
    expect(catalog.models.map((model) => [model.id, model.foldedInto])).toEqual(expect.arrayContaining([["mistral-large-latest", "mistral-large-4-0"]]));
    expect(catalog.others?.map((model) => model.id)).toEqual(["mistral-embed"]);
    // Only the list is asked for: no local server's own routes are tried on the vendor's API.
    expect(asked).toEqual(["https://api.mistral.ai/v1/models"]);
    await read("https://api.eu.mistral.ai");
    expect(asked.at(-1)).toBe("https://api.eu.mistral.ai/v1/models");
    // Large is not on this key: the head of the list, and never an id a picker folds away.
    listed.splice(1, 2, { ...large("mistral-small-latest"), name: "mistral-small-2603" }, { ...large("mistral-small-2603"), name: "mistral-small-2603" });
    const without = await read("https://api.mistral.ai/v1");
    expect(without.models.find((model) => model.id === without.default)?.foldedInto).toBeUndefined();
});
