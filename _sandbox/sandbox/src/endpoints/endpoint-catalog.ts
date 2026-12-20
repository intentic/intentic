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
import { nativeLists, nativeWindows } from "./native-windows.js";

// Reads what an endpoint serves from the server itself, with no compile-time seed floor: live discovery, then the last
// persisted list, then an empty catalog, never an invented one. Persisted because the translator renders its config
// from this list at boot; ordering is compareUnrankedModelIds since these endpoints publish an unranked set.
//
// SETTING THE CONTEXT SIZE PER REQUEST, for whoever calls one of these servers directly. Verified 2026-12-05 against
// Ollama v0.40.21, by reading its source and by running it:
//   - Ollama's OpenAI-compatible routes take none. /v1/chat/completions binds the body to a fixed struct with no
//     `options` (openai/openai.go ChatCompletionRequest) and drops what it does not know: a request carrying
//     `options: {num_ctx: 8192}`, or a top-level `num_ctx`, loaded the model at the server's default 4,096. The one
//     Ollama extension that struct takes is `keep_alive`. /v1/responses and /v1/messages convert the same way.
//   - Ollama's native POST /api/chat does: `options: {num_ctx: 8192}` loaded the same model at 8,192. It takes
//     `messages` and `tools` in the OpenAI shape. The window is part of what a loaded model is keyed on, so a request
//     with another num_ctx, or with none (the next /v1 request put it back to 4,096), RELOADS the model: a whole
//     model load each time, where a repeat of the same num_ctx costs none. A caller that sends num_ctx sends the same
//     one on every request, and does not share the model with a /v1 caller.
//   - What reaches a larger window through /v1 is a model with the window written into it: POST /api/create
//     {model, from, parameters: {num_ctx}} (larger-window.ts), after which /api/show reports it as
//     `serving_context_length` and every route serves it.
//   - The translator can add body fields: CLIProxyAPI v8.1.15 applies its config's `requests.payload` rules
//     (`default` / `override`, a JSON path to a value, matched by model name and `protocol: "openai"`) to an
//     `openai-compatibility` provider's requests; the provider entry itself has no such field. Nothing is rendered
//     for it, because Ollama drops the field and llama.cpp, vLLM and LM Studio fix the window at load.
//   - LM Studio fixes it at load too, and loads on request: POST /api/v1/models/load {model, context_length} (its
//     documented REST API, not run here).
// A model's window is therefore read, never set, by a turn: native-windows.ts says where each server publishes it.

export interface EndpointCatalog {
    // This endpoint's models, newest/strongest first; default is "" exactly when models is empty. Each row carries the
    // reasoning profile its endpoint's Reasoning field resolves to for it, read from `config` on every call.
    // `fresh` asks the server again instead of answering from the list held: for the one caller that has just changed
    // what the server serves.
    readonly models: (id: string, config: EndpointConfig, options?: { readonly fresh?: boolean }) => Promise<{ models: Model[]; default: string }>;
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
        `conversation titles and other one-shot jobs: set it for those in Sandbox ▸ Agent ▸ Jobs.`
    );
};

// How the owner gets a larger window for a model on their own Ollama or LM Studio: the sentences a refusal says after
// what the model accepts and what was needed, and before its own alternatives (another model, a smaller job). Undefined
// for any other server, whose refusal keeps the general advice. An assumed window is said to be one first, with how to
// have the real one read: the owner never set 4,096 anywhere, so a refusal that only quotes it reads as a mistake, and
// on a GPU that would have been given more it is one. "Within a minute" is MODELS_TTL_MS.
export const servedWindowFix = (row: Model): string | undefined => {
    if (row.servedBy === undefined || row.contextWindow === undefined) {
        return undefined;
    }
    const window = row.contextWindow.toLocaleString("en-US");
    if (row.servedBy === "ollama") {
        const why =
            row.contextWindowSource === "assumed"
                ? `Ollama has not loaded ${row.label} yet and gives a model nobody configured ${window} tokens unless its GPU ` +
                  `has 24 GB or more, so that is the window assumed. If yours has, load it once (ollama run ${row.id}) and ` +
                  `the real window is read within a minute. `
                : ``;
        return (
            `${why}To give it more: press a larger window beside it in Sandbox ▸ Models ▸ Local models, which makes a copy ` +
            `of it on your Ollama with that window and no second download; or start Ollama with OLLAMA_CONTEXT_LENGTH=65536, ` +
            `which raises it for every model.`
        );
    }
    const why =
        row.contextWindowSource === "assumed"
            ? `LM Studio has not loaded ${row.label} yet and loads a model with a ${window}-token window unless its Context ` +
              `Length was raised, so that is the window assumed. If you raised it, load it once and the real window is read ` +
              `within a minute. `
            : ``;
    return (
        `${why}To give it more: in LM Studio, raise the model's Context Length slider (when loading it, or as its default ` +
        `under My Models ▸ the gear beside it) and load it again.`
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
    const [response, props, lists] = await Promise.all([
        fetchImpl(`${versionedBase(config.baseUrl)}/models`, {
            headers: endpointHeaders(config),
            signal: AbortSignal.timeout(DISCOVERY_TIMEOUT_MS),
            // allow(silent-catch): a server that cannot be reached discovers nothing, and the catalog falls back to the persisted list (see the top of this file).
        }).catch(() => undefined),
        servedProps(config, fetchImpl),
        nativeLists(config, fetchImpl),
    ]);
    if (response === undefined || !response.ok) {
        return [];
    }
    // allow(silent-catch): a body that is not JSON fails the schema like any malformed list, which falls back to the persisted one.
    const parsed = ModelsResponseSchema.safeParse(await response.json().catch(() => undefined));
    if (!parsed.success) {
        return [];
    }
    // Ollama and LM Studio say each model's window on their own API; the second read is theirs alone.
    const native = await nativeWindows(
        config,
        parsed.data.data.map((entry) => entry.id),
        lists,
        fetchImpl,
    );
    return parsed.data.data.map((entry) => {
        // Row's own number first (vLLM), then the model's on its server's own API (Ollama, LM Studio), then the
        // server-wide one (llama.cpp); absent means unknown downstream. Only the middle one can be an assumption.
        const served = native.get(entry.id);
        const reported = entry.max_model_len ?? (served?.contextWindow === undefined ? props.window : undefined);
        const model: Model = {
            id: entry.id,
            label: entry.display_name ?? labelFor(entry.id),
            ...(reported === undefined
                ? { ...opt("contextWindow", served?.contextWindow), ...opt("contextWindowSource", served?.contextWindowSource) }
                : { contextWindow: reported, contextWindowSource: "reported" as const }),
            ...opt("contextWindowMax", served?.contextWindowMax),
            ...opt("servedBy", served?.servedBy),
        };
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
        models: async (id, config, asked) => {
            if (asked?.fresh === true) {
                cache.drop(id);
            }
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
