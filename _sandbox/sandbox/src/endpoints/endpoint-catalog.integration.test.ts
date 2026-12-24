import { WORKSPACE_ROOT } from "@intentic/constants";
import { link, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LOCAL_MODEL_INSTANT } from "@intentic/sandbox-contract/schemas/capabilities";
import { z } from "zod";
import { createEndpointCatalog, servedWindowFix } from "./endpoint-catalog.js";

// The id is the routing key, never rewritten; a local model's id is often the weights file's absolute path, which the
// label must not be.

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

test("a weights path is labelled by the model, not by where the file sits", async () => {
    const catalog = await catalogOf([{ id: `${WORKSPACE_ROOT}/.intentic/local/cache/models/Qwen3.8-27B-UD-Q4_K_M.gguf` }]);
    expect(catalog.models).toEqual([{ id: "/work/.intentic/local/cache/models/Qwen3.8-27B-UD-Q4_K_M.gguf", label: "Qwen3.8-27B-UD-Q4_K_M" }]);
    // The id is what a turn dials, so it survives verbatim, including as the endpoint's default.
    expect(catalog.default).toBe("/work/.intentic/local/cache/models/Qwen3.8-27B-UD-Q4_K_M.gguf");
});

test("a plain id stands as it is, and a published display name still wins", async () => {
    const catalog = await catalogOf([{ id: "gpt-4o-mini" }, { id: "meta-llama/Llama-3-8B" }, { id: "qwen3-coder", display_name: "Qwen3 Coder" }]);
    expect(catalog.models.map((model) => model.label)).toEqual(["Llama-3-8B", "Qwen3 Coder", "gpt-4o-mini"]);
});

test("a vendor's image, video, music and grounded-answer models stand beside its chat models, not among them", async () => {
    const catalog = await catalogOf([
        { id: "models/gemini-3-pro-preview" },
        { id: "models/imagen-4.0-generate-001" },
        { id: "models/veo-3.0-generate-001" },
        { id: "models/lyria-realtime-exp" },
        { id: "models/aqa" },
        { id: "models/gemini-embedding-001" },
    ]);
    expect(catalog.models.map((model) => model.id)).toEqual(["models/gemini-3-pro-preview"]);
    expect(Object.fromEntries((catalog.others ?? []).map((model) => [model.id, model.produces]))).toEqual({
        "models/aqa": [],
        "models/gemini-embedding-001": ["embeddings"],
        "models/imagen-4.0-generate-001": ["image"],
        "models/lyria-realtime-exp": ["audio"],
        "models/veo-3.0-generate-001": ["video"],
    });
});

test("a Gemini key opens on the model a free key may use, not on the agents Google lists first", async () => {
    const listed = [
        { id: "models/antigravity-preview-09-2026" },
        { id: "models/deep-research-max-preview-04-2026" },
        { id: "models/gemini-4-neon" },
        { id: "models/gemini-3.5-flash-lite" },
    ];
    const google = "https://generativelanguage.googleapis.com/v1beta/openai";
    expect((await catalogOf(listed, undefined, google)).default).toBe("models/gemini-3.5-flash-lite");
    // Not listed (retired, or renamed again): the head of the list, as for any other server.
    expect((await catalogOf(listed.slice(2, 3), undefined, google)).default).toBe("models/gemini-4-neon");
    expect((await catalogOf(listed)).default).not.toBe("models/gemini-3.5-flash-lite");
});

// Refuse turns that exceed the server's advertised capacity.

test("llama.cpp's served window is read off /props and stands for every row that server lists", async () => {
    // The real server's shape: the slot's window after the flag is divided/clamped, unrelated to weights.
    const catalog = await catalogOf([{ id: "/cache/Llama-3.2-3B-Instruct-Q4_K_M.gguf" }], {
        default_generation_settings: { n_ctx: 16_384 },
    });
    expect(catalog.models[0]?.contextWindow).toBe(16_384);
    // The server said so, which is what separates it from a default assumed for a model not loaded yet.
    expect(catalog.models[0]?.contextWindowSource).toBe("reported");
});

test("a row's own max_model_len beats the server-wide probe: one vLLM can serve several models", async () => {
    const catalog = await catalogOf([{ id: "small", max_model_len: 8_192 }, { id: "big", max_model_len: 131_072 }, { id: "quiet" }], {
        default_generation_settings: { n_ctx: 32_768 },
    });
    const windows = Object.fromEntries(catalog.models.map((model) => [model.id, model.contextWindow]));
    expect(windows).toEqual({ small: 8_192, big: 131_072, quiet: 32_768 });
});

test("a server that publishes no window says nothing, and nothing is invented for it", async () => {
    const catalog = await catalogOf([{ id: "gpt-4o-mini" }]);
    expect(catalog.models[0]).toEqual({ id: "gpt-4o-mini", label: "gpt-4o-mini" });
    expect(catalog.models[0]?.contextWindow).toBeUndefined();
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

test("an Ollama model not loaded yet is measured against Ollama's default, said to be an assumption", async () => {
    const windows = await nativeCatalog([{ id: "qwen3:32b" }], { "/api/ps": { models: [] } }, { "qwen3:32b": QWEN_SHOW });
    // 4,096 is what it would be served with, 40,960 what a larger window can be raised to.
    expect(windows["qwen3:32b"]).toEqual({ contextWindow: 4_096, contextWindowSource: "assumed", contextWindowMax: 40_960, servedBy: "ollama" });
});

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

test("a loaded Ollama model's window is the one it runs with, whatever its Modelfile or the default says", async () => {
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

// The refusal has already said the two numbers; this is the part that says what to press or set, and it has to say an
// assumed window is one, since the owner never typed 4,096 anywhere.
test("a refusal on an assumed window names the fixes for the server that serves it", () => {
    const ollama = servedWindowFix({ id: "qwen3:32b", label: "qwen3:32b", contextWindow: 4_096, contextWindowSource: "assumed", servedBy: "ollama" });
    expect(ollama).toContain("has not loaded qwen3:32b yet");
    // An owner whose GPU would have been given more is told how to have the real window read.
    expect(ollama).toContain("ollama run qwen3:32b");
    expect(ollama).toContain("OLLAMA_CONTEXT_LENGTH");
    expect(ollama).toContain("Sandbox ▸ Models ▸ Local models");
    const lmStudio = servedWindowFix({ id: "deepseek-r1", label: "deepseek-r1", contextWindow: 4_096, contextWindowSource: "assumed", servedBy: "lmstudio" });
    expect(lmStudio).toContain("Context Length slider");
    expect(lmStudio).not.toContain("OLLAMA_CONTEXT_LENGTH");
    // A window the server reported is not called an assumption, and still names the same fixes.
    const loaded = servedWindowFix({ id: "qwen3:32b", label: "qwen3:32b", contextWindow: 8_192, contextWindowSource: "reported", servedBy: "ollama" });
    expect(loaded).not.toContain("assumed");
    expect(loaded).toContain("OLLAMA_CONTEXT_LENGTH");
    // Any other server keeps the general advice.
    expect(servedWindowFix({ id: "qwen", label: "qwen", contextWindow: 8_192, contextWindowSource: "reported" })).toBeUndefined();
});

test("a /props answer in a shape we don't know leaves the window unknown rather than mangled", async () => {
    const catalog = await catalogOf([{ id: "gpt-4o-mini" }], { default_generation_settings: { n_ctx: "lots" }, total_slots: 4 });
    expect(catalog.models[0]?.contextWindow).toBeUndefined();
});

// llama.cpp drops a turn's tools without a word when the template cannot call them, so a positive "no" marks the row;
// the chat picker and the turn door both read the mark.
test("a server whose chat template cannot call tools marks its model as helper-only", async () => {
    const catalog = await catalogOf([{ id: "/cache/gemma-3-4b-it-Q4_K_M.gguf" }], {
        default_generation_settings: { n_ctx: 32_768 },
        chat_template_caps: { supports_tools: false, supports_tool_calls: false, supports_system_role: true },
    });
    expect(catalog.models).toEqual([
        {
            id: "/cache/gemma-3-4b-it-Q4_K_M.gguf",
            label: "gemma-3-4b-it-Q4_K_M",
            contextWindow: 32_768,
            contextWindowSource: "reported",
            helperOnly: "no-tool-calls",
        },
    ]);
});

// Only a positive answer gates: vLLM and remote gateways say nothing, and an older llama.cpp says nothing of tools.
test("a server that says it can call tools, or says nothing about it, leaves the model usable", async () => {
    const able = await catalogOf([{ id: "qwen" }], { chat_template_caps: { supports_tools: true, supports_tool_calls: true } });
    expect(able.models[0]).toEqual({ id: "qwen", label: "qwen" });
    const silent = await catalogOf([{ id: "qwen" }], { default_generation_settings: { n_ctx: 8_192 } });
    expect(silent.models[0]).toEqual({ id: "qwen", label: "qwen", contextWindow: 8_192, contextWindowSource: "reported" });
    const noProps = await catalogOf([{ id: "qwen" }]);
    expect(noProps.models[0]).toEqual({ id: "qwen", label: "qwen" });
});

// Each fact is read on its own, so one in a shape we don't know does not take the other with it.
test("caps in a shape we don't know leave the window standing, and the model usable", async () => {
    const catalog = await catalogOf([{ id: "qwen" }], { default_generation_settings: { n_ctx: 16_384 }, chat_template_caps: "yes" });
    expect(catalog.models[0]).toEqual({ id: "qwen", label: "qwen", contextWindow: 16_384, contextWindowSource: "reported" });
});

// The instant rung is sold as too small for a turn, so it is enforced like one that cannot call tools, whichever card
// serves the weights: llama-server lists them under the path it loaded.
test("the curated quick-jobs model is helper-only by its weights file, and a turn with no model named avoids it", async () => {
    const instant = `/work/.intentic/local/cache/models/${LOCAL_MODEL_INSTANT.id.split("/").at(-1)}`;
    const catalog = await catalogOf([{ id: instant }, { id: `${WORKSPACE_ROOT}/.intentic/local/cache/models/Qwen3.5-9B-Q4_K_M.gguf` }], {
        chat_template_caps: { supports_tool_calls: true },
    });
    expect(catalog.models.find((model) => model.id === instant)?.helperOnly).toBe("instant-tier");
    expect(catalog.default).toBe("/work/.intentic/local/cache/models/Qwen3.5-9B-Q4_K_M.gguf");
    // A server serving only helper-only rows still names one, which the turn's refusal then explains.
    expect((await catalogOf([{ id: instant }])).default).toBe(instant);
});

// The persisted list is what answers once the server stops; a write that truncated it in place would leave a crash's
// half-record there. A rename gives the new list its own file, which the link to the old one shows.
// (2026-12-22) A decision model answers typed questions and nothing else: listed as a chat model it was every chat's
// default on its card, and every message to it a 501.
test("a decision model is known by what its server says it gives back, and is no chat's default", async () => {
    const d1 = `${WORKSPACE_ROOT}/.intentic/local/cache/models/d1-2B-Q4_K_M.gguf`;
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

test("Ollama and LM Studio say a decision model on their own APIs", async () => {
    const dir = await mkdtemp(join(tmpdir(), "endpoint-catalog-"));
    const listed = async (routes: Readonly<Record<string, unknown>>, shows: Readonly<Record<string, unknown>> = {}) =>
        createEndpointCatalog(dir, nativeFetch([{ id: "qwen3:32b" }, { id: "d1" }], routes, shows)).models(`host-${Object.keys(routes)[0]}`, {
            baseUrl: "http://host.docker.internal:11434/v1",
            protocol: "openai",
        });
    const ollama = await listed({ "/api/ps": { models: [] } }, { "qwen3:32b": QWEN_SHOW, d1: { ...QWEN_SHOW, capabilities: ["decision"] } });
    const lmStudio = await listed({
        "/api/v1/models": {
            models: [
                { type: "llm", key: "qwen3:32b", max_context_length: 40_960, loaded_instances: [] },
                { type: "decision", key: "d1", max_context_length: 8_192, loaded_instances: [] },
            ],
        },
    });
    for (const catalog of [ollama, lmStudio]) {
        expect(catalog.models.map((model) => model.id)).toEqual(["qwen3:32b"]);
        expect(catalog.others?.map((model) => [model.id, model.produces])).toEqual([["d1", ["decisions"]]]);
    }
});

test("OpenRouter is asked for every kind something here can use, which its plain list leaves out", async () => {
    const dir = await mkdtemp(join(tmpdir(), "endpoint-catalog-"));
    const asked: string[] = [];
    const rows = [
        { id: "openai/gpt-6-luna", architecture: { output_modalities: ["text"] } },
        { id: "openai/gpt-6-luna-decisions", architecture: { output_modalities: ["decisions"] } },
    ];
    const fetchImpl = Object.assign(
        async (url: string | URL | Request): Promise<Response> => {
            asked.push(String(url));
            return new URL(String(url)).pathname.endsWith("/models") ? jsonOf({ data: rows }) : new Response("not found", { status: 404 });
        },
        { preconnect: () => undefined },
    );
    const catalog = await createEndpointCatalog(dir, fetchImpl).models("router", { baseUrl: "https://openrouter.ai/api/v1", protocol: "openai" });
    expect(asked).toContain("https://openrouter.ai/api/v1/models?output_modalities=text,decisions,image,speech,transcription");
    expect(catalog.models.map((model) => model.id)).toEqual(["openai/gpt-6-luna"]);
    expect(catalog.others?.map((model) => model.id)).toEqual(["openai/gpt-6-luna-decisions"]);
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

test("the last known list is replaced whole, never rewritten in place", async () => {
    const dir = await mkdtemp(join(tmpdir(), "endpoint-catalog-"));
    await writeFile(join(dir, "local.json"), JSON.stringify([{ id: "old", label: "old" }]));
    await link(join(dir, "local.json"), join(dir, "before.json"));
    const fetchImpl = (async () => Response.json({ data: [{ id: "new" }] })) as unknown as typeof fetch;
    const catalog = createEndpointCatalog(dir, fetchImpl);
    await catalog.models("local", { baseUrl: "http://127.0.0.1:40100/v1", protocol: "openai" });
    expect(JSON.parse(await readFile(join(dir, "local.json"), "utf8"))).toEqual([{ id: "new", label: "new" }]);
    expect(JSON.parse(await readFile(join(dir, "before.json"), "utf8"))).toEqual([{ id: "old", label: "old" }]);
    // And it is the list that answers when the server no longer does.
    const offline = createEndpointCatalog(dir, (async () => new Response("down", { status: 503 })) as unknown as typeof fetch);
    expect((await offline.models("local", { baseUrl: "http://127.0.0.1:40100/v1", protocol: "openai" })).models).toEqual([
        { id: "new", label: "new" },
    ]);
});

// An endpoint's Reasoning field reaches each row as its model's resolved profile, read from the config on every call
// rather than held with the probed list, so an edit to the field shows on the next read.
test("each row carries the profile its endpoint declares for it, and an edit reaches the next read", async () => {
    const dir = await mkdtemp(join(tmpdir(), "endpoint-catalog-"));
    const fetchImpl = Object.assign(
        async (): Promise<Response> =>
            new Response(JSON.stringify({ data: [{ id: "gpt-oss:20b" }, { id: "qwen3:32b" }] }), { headers: { "content-type": "application/json" } }),
        { preconnect: () => undefined },
    );
    const catalog = createEndpointCatalog(dir, fetchImpl);
    const config = { baseUrl: "http://127.0.0.1:40100/v1", protocol: "openai" as const };
    const profiled = await catalog.models("local", { ...config, reasoning: `{"models": {"qwen3:32b": {"mode": "omit", "thinking": false}}}` });
    expect(Object.fromEntries(profiled.models.map((model) => [model.id, model.reasoning]))).toEqual({
        "gpt-oss:20b": undefined,
        "qwen3:32b": { mode: "omit", thinking: false },
    });
    const edited = await catalog.models("local", { ...config, reasoning: `{"allowedEfforts": ["low", "medium", "high"]}` });
    expect(edited.models.map((model) => model.reasoning)).toEqual([
        { mode: "inherit", allowedEfforts: ["low", "medium", "high"] },
        { mode: "inherit", allowedEfforts: ["low", "medium", "high"] },
    ]);
    const cleared = await catalog.models("local", config);
    expect(cleared.models.every((model) => model.reasoning === undefined)).toBe(true);
});
