import { mkdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { cachedAsync } from "@intentic/base/held";
import { withReasoning } from "@intentic/sandbox-contract/schemas/endpoint-reasoning";
import { compareUnrankedModelIds } from "@intentic/sandbox-contract/models/model-order";
import { type EndpointConfig, LOCAL_MODELS } from "@intentic/sandbox-contract/schemas/capabilities";
import { type HelperOnly, type Model, ModelSchema } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { z } from "zod";
import { opt } from "../opt.js";
import { cacheFile } from "../store/open-document.js";
import { localTolerantFetch } from "../system/tls/local-tls.js";
import { endpointHeaders, unversionedBase, versionedBase } from "./endpoint-config.js";

// Reads what an endpoint serves from the server itself, with no compile-time seed floor: live discovery, then the last
// persisted list, then an empty catalog, never an invented one. Persisted because the translator renders its config
// from this list at boot; ordering is compareUnrankedModelIds since these endpoints publish an unranked set.

export interface EndpointCatalog {
    // This endpoint's models, newest/strongest first; default is "" exactly when models is empty. Each row carries the
    // reasoning profile its endpoint's Reasoning field resolves to for it, read from `config` on every call.
    readonly models: (id: string, config: EndpointConfig) => Promise<{ models: Model[]; default: string }>;
    // Drops an endpoint's cache and persisted list, since its config changed or it was removed.
    readonly forget: (id: string) => Promise<void>;
}

// Short: a self-configured endpoint is one the user is actively iterating on, an hour's lag reads as broken.
const MODELS_TTL_MS = 60_000;
// Long enough for a cold remote gateway, short enough that a dead endpoint doesn't hold up the boot render.
const DISCOVERY_TIMEOUT_MS = 10_000;

// Non-chat rows to exclude from the picker, same filter and reason as the Kimi catalog: a chat turn against them fails.
// Google's key lists its image, video, music and grounded-answer models beside the chat ones (imagen, veo, lyria, aqa):
// a first Gemini key read as 46 rows, a reader opened the picker on them and closed it (session replay, 2026-11-16).
const isChatModel = (model: Model): boolean =>
    !/(embedding|embed|whisper|tts|audio|rerank|moderation|image-generation|imagen|veo-|lyria|(?:^|\/)aqa$)/i.test(model.id);

// Both protocols answer GET {base}/v1/models the same; a display_name gets a named row, otherwise label-only.
const ModelsResponseSchema = z.object({
    data: z.array(
        z.object({
            id: z.string().min(1),
            display_name: z.string().optional(),
            // vLLM's per-row field; beats the server-wide probe below when present.
            max_model_len: z.number().positive().optional(),
        }),
    ),
});

// llama.cpp's /props, read outside /v1 at server-root; 404 (vLLM, a remote gateway) means both facts are unknown. Each is
// parsed on its own, so a shape we don't know in one leaves the other standing.
// The per-slot window, not the weights' context.
const WindowPropsSchema = z.object({
    default_generation_settings: z.object({ n_ctx: z.number().positive().optional() }).optional(),
    n_ctx: z.number().positive().optional(),
});
// What the chat template can express (llama.cpp's common/jinja/caps.cpp, on /props since before the pinned b11146).
// llama.cpp parses a reply's tool calls only when `supports_tool_calls` holds, and a request's tools are dropped without
// a word when it does not (ggml-org/llama.cpp#27129), so false is the one answer that gates; absent or true does not.
const CapsPropsSchema = z.object({ chat_template_caps: z.object({ supports_tool_calls: z.boolean().optional() }) });

interface ServedProps {
    readonly window?: number;
    readonly toolCalls?: boolean;
}

const servedProps = async (config: EndpointConfig, fetchImpl: typeof fetch): Promise<ServedProps> => {
    const response = await fetchImpl(`${unversionedBase(config.baseUrl)}/props`, {
        headers: endpointHeaders(config),
        signal: AbortSignal.timeout(DISCOVERY_TIMEOUT_MS),
        // allow(silent-catch): /props is llama-server's alone; a server without it, or one that does not answer in time, just says nothing extra.
    }).catch(() => undefined);
    if (response === undefined || !response.ok) {
        return {};
    }
    // allow(silent-catch): a body that is not JSON fails both schemas below, which reads as no window and no tool answer.
    const body: unknown = await response.json().catch(() => undefined);
    const window = WindowPropsSchema.safeParse(body);
    const caps = CapsPropsSchema.safeParse(body);
    const served = window.success ? (window.data.default_generation_settings?.n_ctx ?? window.data.n_ctx) : undefined;
    const toolCalls = caps.success ? caps.data.chat_template_caps.supports_tool_calls : undefined;
    return { ...opt("window", served), ...opt("toolCalls", toolCalls) };
};

// Ollama and LM Studio publish no window on /v1/models and no /props, but each says, on its own API, the window a LOADED
// model was given, which is what a turn is measured against. A model not loaded yet stays unknown: its window is chosen
// when it loads, and the server's default (Ollama's is a few thousand tokens) is not something to guess at.
// Ollama: GET /api/ps, `context_length` per running model (docs.ollama.com/api/ps). LM Studio: GET /api/v1/models,
// `loaded_instances[].config.context_length` per model key (lmstudio.ai/docs/developer/rest/list). Any other server
// 404s on both, and each parse stands on its own.
const OllamaRunningSchema = z.object({
    models: z.array(z.object({ name: z.string(), model: z.string().optional(), context_length: z.number().positive().optional() })),
});
const LmStudioModelsSchema = z.object({
    models: z.array(
        z.object({
            key: z.string(),
            loaded_instances: z.array(z.object({ id: z.string(), config: z.object({ context_length: z.number().positive() }) })).optional(),
        }),
    ),
});

const nativeJson = async (config: EndpointConfig, path: string, fetchImpl: typeof fetch): Promise<unknown> => {
    const response = await fetchImpl(`${unversionedBase(config.baseUrl)}${path}`, {
        headers: endpointHeaders(config),
        signal: AbortSignal.timeout(DISCOVERY_TIMEOUT_MS),
        // allow(silent-catch): these native routes are Ollama's and LM Studio's only; any other server, or a slow one, simply has no loaded windows to add.
    }).catch(() => undefined);
    // allow(silent-catch): a body that is not JSON fails the caller's schema, the same "nothing loaded" as a missing route.
    return response?.ok === true ? await response.json().catch(() => undefined) : undefined;
};

// Each loaded model's window, by every id a /v1/models row may carry for it.
export const loadedWindows = async (config: EndpointConfig, fetchImpl: typeof fetch): Promise<ReadonlyMap<string, number>> => {
    const [ollama, lmStudio] = await Promise.all([nativeJson(config, "/api/ps", fetchImpl), nativeJson(config, "/api/v1/models", fetchImpl)]);
    const windows = new Map<string, number>();
    for (const running of OllamaRunningSchema.safeParse(ollama).data?.models ?? []) {
        if (running.context_length !== undefined) {
            windows.set(running.name, running.context_length);
            windows.set(running.model ?? running.name, running.context_length);
        }
    }
    for (const model of LmStudioModelsSchema.safeParse(lmStudio).data?.models ?? []) {
        for (const instance of model.loaded_instances ?? []) {
            windows.set(instance.id, instance.config.context_length);
            if (!windows.has(model.key)) {
                windows.set(model.key, instance.config.context_length);
            }
        }
    }
    return windows;
};

// The curated rungs sold as too small for a turn, by weights file: llama-server lists its model under the path it
// loaded, so the file name is what matches, whichever card (or hand-added endpoint) serves those weights.
const fileOf = (id: string): string => id.split("/").at(-1) ?? "";
const INSTANT_FILES: ReadonlySet<string> = new Set(LOCAL_MODELS.filter((choice) => choice.tier === "instant").map((choice) => fileOf(choice.id)));

// Only a positive answer makes a row helper-only; a server that says nothing about tools stays usable as it was.
export const helperOnlyOf = (id: string, toolCalls: boolean | undefined): HelperOnly | undefined => {
    if (toolCalls === false) {
        return "no-tool-calls";
    }
    return INSTANT_FILES.has(fileOf(id)) ? "instant-tier" : undefined;
};

// Why a turn on a helper-only row was refused, in words the owner can act on: why this model cannot, what to do for the
// chat, and where the model is still useful.
export const helperOnlyRefusal = (label: string, reason: HelperOnly): string => {
    const why =
        reason === "no-tool-calls"
            ? `${label} cannot call tools: its server reports a chat template with no tool calling, and an agent turn is made of tool calls`
            : `${label} is the small local model kept for quick jobs, too small to drive an agent turn`;
    return (
        `${why}, so nothing was sent. Pick a model that can for this chat. This one can still write commit messages, ` +
        `session titles and other one-shot jobs: set it for those in Sandbox ▸ Agent ▸ Models.`
    );
};

// The row's label, never the id: a bare id stands as-is, a path-shaped one (llama-server's weights path) keeps only the
// last segment, minus .gguf.
const labelFor = (id: string): string => {
    const name = (id.split("/").at(-1) ?? "").replace(/\.gguf$/i, "");
    return name === "" ? id : name;
};

const discover = async (config: EndpointConfig, fetchImpl: typeof fetch): Promise<Model[]> => {
    // Every read at once: the probes are independent of the models list, so silence costs one timeout.
    const [response, props, loaded] = await Promise.all([
        fetchImpl(`${versionedBase(config.baseUrl)}/models`, {
            headers: endpointHeaders(config),
            signal: AbortSignal.timeout(DISCOVERY_TIMEOUT_MS),
            // allow(silent-catch): a server that cannot be reached discovers nothing, and the catalog falls back to the persisted list (see the top of this file).
        }).catch(() => undefined),
        servedProps(config, fetchImpl),
        loadedWindows(config, fetchImpl),
    ]);
    if (response === undefined || !response.ok) {
        return [];
    }
    // allow(silent-catch): a body that is not JSON fails the schema like any malformed list, which falls back to the persisted one.
    const parsed = ModelsResponseSchema.safeParse(await response.json().catch(() => undefined));
    if (!parsed.success) {
        return [];
    }
    return parsed.data.data.map((entry) => {
        const model: Model = { id: entry.id, label: entry.display_name ?? labelFor(entry.id) };
        // Row's own number first (vLLM), then the loaded model's (Ollama, LM Studio), then the server-wide one
        // (llama.cpp); absent means unknown downstream.
        const contextWindow = entry.max_model_len ?? loaded.get(entry.id) ?? props.window;
        if (contextWindow !== undefined) {
            model.contextWindow = contextWindow;
        }
        // Server-wide like the window: one llama-server serves one model, with one template.
        const helperOnly = helperOnlyOf(entry.id, props.toolCalls);
        if (helperOnly !== undefined) {
            model.helperOnly = helperOnly;
        }
        return model;
    });
};

// The default is what a turn that names no model runs on, so it is the first row that can run one; a server serving
// only helper-only rows still names its first, which the turn's refusal then explains.
const ordered = (models: readonly Model[]): { models: Model[]; default: string } => {
    const list = models.filter(isChatModel).toSorted((left, right) => compareUnrankedModelIds(left.id, right.id));
    return { models: list, default: (list.find((model) => model.helperOnly === undefined) ?? list[0])?.id ?? "" };
};

export interface EndpointCatalogOptions {
    // Called when a read finds a different list from the one last persisted: a model pulled on the server after its card
    // was added, or a server that was down when it was. The translator renders its entries from these lists, so it has
    // to be told, or the new model is listed in the picker and refused by the proxy.
    readonly onChanged?: (id: string) => void;
}

const sameIds = (left: readonly Model[], right: readonly Model[]): boolean =>
    left.length === right.length && left.every((model, index) => model.id === right[index]?.id);

// fetchImpl is injectable so a test never reaches a live server; its default tolerates a self-signed cert on localhost
// only, since local model servers and a dev-platform trial live there.
export const createEndpointCatalog = (
    persistDir: string,
    fetchImpl: typeof fetch = localTolerantFetch,
    options: EndpointCatalogOptions = {},
): EndpointCatalog => {
    // Only a list the server itself answered with is held, so the next read re-probes instead of pinning a stale list.
    const cache = cachedAsync<string, { readonly value: { models: Model[]; default: string }; readonly discovered: boolean }>({
        ttlMs: MODELS_TTL_MS,
        keep: (read) => read.discovered,
    });
    const persistPath = (id: string): string => join(persistDir, `${id}.json`);

    // Parsed through the schema, not trusted: a record from an older daemon or a truncated write reads as nothing
    // known, never half-formed. Written atomically, so a crash mid-write can't leave the truncated record either.
    const persisted = (id: string) =>
        cacheFile<Model[]>(persistPath(id), { parse: (raw) => z.array(ModelSchema).safeParse(raw).data, fallback: () => [] });

    return {
        models: async (id, config) => {
            const read = await cache.get(id, async () => {
                const discovered = await discover(config, fetchImpl);
                if (discovered.length > 0) {
                    const value = ordered(discovered);
                    await mkdir(dirname(persistPath(id)), { recursive: true });
                    const before = await persisted(id).read();
                    await persisted(id).update(() => value.models);
                    if (!sameIds(before, value.models)) {
                        options.onChanged?.(id);
                    }
                    return { value, discovered: true };
                }
                return { value: ordered(await persisted(id).read()), discovered: false };
            });
            // Stamped on the way out, never into the held or persisted list: an edit to the field reaches the next read,
            // however recently the server was asked what it serves.
            return { ...read.value, models: withReasoning(read.value.models, config.reasoning) };
        },
        forget: async (id) => {
            cache.drop(id);
            await rm(persistPath(id), { force: true });
        },
    };
};
