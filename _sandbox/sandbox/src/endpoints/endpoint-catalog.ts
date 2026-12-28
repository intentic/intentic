import { mkdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { cachedAsync } from "@intentic/base/held";
import { withReasoning } from "@intentic/sandbox-contract/schemas/endpoint-reasoning";
import { byKind, kindsByName, makes, type ModelKind } from "@intentic/sandbox-contract/models/endpoints/model-kinds";
import { DEEPSEEK_ROOT, keyProviderFor } from "@intentic/sandbox-contract/models/key-providers";
import { compareUnrankedModelIds } from "@intentic/sandbox-contract/models/model-order";
import { LOCAL_DECISION_MODELS } from "@intentic/sandbox-contract/models/endpoints/local-decision-models";
import { type EndpointConfig, LOCAL_MODELS } from "@intentic/sandbox-contract/schemas/capabilities";
import { type HelperOnly, type Model, ModelSchema } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { z } from "zod";
import { opt } from "../opt.js";
import { cacheFile } from "../store/open-document.js";
import { localTolerantFetch } from "../system/tls/local-tls.js";
import { endpointHeaders, isDeepSeek, isMistral, isOpenRouter, unversionedBase, versionedBase } from "./endpoint-config.js";
import { mistralRows } from "./mistral/mistral-models.js";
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

// What an endpoint serves: the models a chat can run on, and beside them the ones that write no text (a decision model,
// one that draws or embeds), each saying what it gives back (models/endpoints/model-kinds.ts).
export interface EndpointModels {
    readonly models: Model[];
    readonly others?: Model[];
    readonly default: string;
}

export interface EndpointCatalog {
    // This endpoint's models, newest/strongest first; default is "" exactly when models is empty. Each row carries the
    // reasoning profile its endpoint's Reasoning field resolves to for it, read from `config` on every call.
    // `fresh` asks the server again instead of answering from the list held: for the one caller that has just changed
    // what the server serves.
    readonly models: (id: string, config: EndpointConfig, options?: { readonly fresh?: boolean }) => Promise<EndpointModels>;
    // The voices the server publishes for one of its speech models, in its order; empty where it publishes none. Read apart
    // from the list, which every picker loads: OpenRouter's 56 speech models name 5,000 voices between them (2026-12-24).
    readonly voices: (id: string, config: EndpointConfig, model: string) => Promise<readonly string[]>;
    // Drops an endpoint's cache and persisted list, since its config changed or it was removed.
    readonly forget: (id: string) => Promise<void>;
}

// Short: a self-configured endpoint is one the user is actively iterating on, an hour's lag reads as broken.
const MODELS_TTL_MS = 60_000;
// Long enough for a cold remote gateway, short enough that a dead endpoint doesn't hold up the boot render.
const DISCOVERY_TIMEOUT_MS = 10_000;

// OpenRouter lists its text models unless other kinds are asked for, so the ones something here can use from a connection
// are: a job's (model-roles.ts `accepts`), and what speaks and hears (schemas/voice.ts). Any other server lists what it has.
const OPENROUTER_KINDS = ["text", "decisions", "image", "speech", "transcription"] as const satisfies readonly ModelKind[];
const modelsUrl = (config: EndpointConfig): string => {
    const url = `${versionedBase(config.baseUrl)}/models`;
    return isOpenRouter(config) ? `${url}?output_modalities=${OPENROUTER_KINDS.join(",")}` : url;
};

// Both protocols answer GET {base}/v1/models the same; a display_name gets a named row, otherwise label-only.
const ModelsResponseSchema = z.object({
    data: z.array(
        z.object({
            id: z.string().min(1),
            display_name: z.string().optional(),
            // vLLM's per-row field; beats the server-wide probe below when present.
            max_model_len: z.number().positive().optional(),
            // What the model gives back, in OpenRouter's words, which llama.cpp repeats; other servers leave it out.
            architecture: z.object({ output_modalities: z.array(z.string()).optional() }).nullish(),
            owned_by: z.string().nullish(),
            // OpenRouter's, on its speech models.
            supported_voices: z.array(z.string()).nullish(),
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
// What the chat template can express (llama.cpp's common/jinja/caps.cpp, on /props since before b11146).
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
        // /props is llama-server's alone; a server without it, or one that does not answer in time, just says nothing extra.
    }).catch(() => undefined);
    if (response === undefined || !response.ok) {
        return {};
    }
    // a body that is not JSON fails both schemas below, which reads as no window and no tool answer.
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
const helperOnlyOf = (id: string, toolCalls: boolean | undefined): HelperOnly | undefined => {
    if (toolCalls === false) {
        return "no-tool-calls";
    }
    return INSTANT_FILES.has(fileOf(id)) ? "instant-tier" : undefined;
};

// Why no turn runs on a row: only good for one-shot jobs, or it writes no text at all (models/endpoints/model-kinds.ts).
export type NoTurn = HelperOnly | "no-text";

/** Why the served row can run no turn; undefined where it can. */
export const noTurnOf = (row: Model): NoTurn | undefined => (makes(row, "text") ? row.helperOnly : "no-text");

// Why a turn on such a row was refused, in words the owner can act on: why this model cannot, what to do for the chat,
// and where the model is still useful.
export const helperOnlyRefusal = (label: string, reason: NoTurn): string => {
    if (reason === "no-text") {
        return `${label} writes no text, so it cannot run a chat and nothing was sent. Pick a model that can for this chat.`;
    }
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
// last segment, minus .gguf. A decision model the sandbox offers goes by the name it was offered under.
const labelFor = (id: string): string => {
    const file = id.split("/").at(-1) ?? "";
    const offered = LOCAL_DECISION_MODELS.find((choice) => choice.id.endsWith(`/${file}`));
    const name = file.replace(/\.gguf$/i, "");
    return offered?.label ?? (name === "" ? id : name);
};

type ListedModel = z.infer<typeof ModelsResponseSchema>["data"][number];

const isText = (kinds: readonly string[]): boolean => kinds.length === 1 && kinds[0] === "text";

// What a row gives back: its server's own word, on the program's native API or on the list, else what its name says.
// llama.cpp lists text for every model with no other head it knows, one that cannot write included (tools/server/README.md
// at b13665), so its plain text is no answer.
const producesOf = (entry: ListedModel, native: readonly string[] | undefined): readonly string[] => {
    const listed = entry.architecture?.output_modalities ?? [];
    const said = native ?? (entry.owned_by === "llamacpp" && isText(listed) ? [] : listed);
    return said.length === 0 ? kindsByName(entry.id) : said;
};

// A row as it is kept: what the picker is served, and the voices, which it is not (EndpointCatalog.voices).
const ListedRowSchema = ModelSchema.extend({ voices: z.array(z.string()).optional() });
type ListedRow = z.infer<typeof ListedRowSchema>;

// api-docs.deepseek.com/api/list-models publishes the served window, thinking levels and vision per model.
// Its optional fields are independent. An id alone is still a usable model.
const DeepSeekList = z.object({
    data: z.array(z.object({
        id: z.string().min(1),
        name: z.string().min(1).optional().catch(undefined),
        context_window: z.number().int().positive().optional().catch(undefined),
        input_modalities: z.array(z.string()).nonempty().optional().catch(undefined),
        effort: z.object({ supported_levels: z.array(z.string()).nonempty() }).optional().catch(undefined),
    })),
});
const deepSeekRows = (body: unknown): Model[] => {
    const rows = DeepSeekList.safeParse(body).data?.data ?? [];
    return rows.map((row): Model => ({
        id: row.id,
        label: row.name ?? row.id,
        ...opt("acceptsImages", row.input_modalities?.includes("image")),
        ...(row.context_window === undefined ? {} : { contextWindow: row.context_window, contextWindowSource: "reported" }),
        ...(row.effort === undefined ? {} : { efforts: row.effort.supported_levels, badges: ["reasoning"] }),
    }));
};

// A vendor whose list says more than ids, read whole.
interface VendorList {
    readonly url: string;
    readonly rows: (body: unknown) => Model[];
}
const vendorListOf = (config: EndpointConfig): VendorList | undefined => {
    if (isDeepSeek(config)) {
        return { url: `${DEEPSEEK_ROOT}/models`, rows: deepSeekRows };
    }
    return isMistral(config) ? { url: modelsUrl(config), rows: mistralRows } : undefined;
};

const discover = async (config: EndpointConfig, fetchImpl: typeof fetch): Promise<ListedRow[]> => {
    const vendor = vendorListOf(config);
    const reading = fetchImpl(vendor?.url ?? modelsUrl(config), {
        headers: endpointHeaders(config),
        signal: AbortSignal.timeout(DISCOVERY_TIMEOUT_MS),
        ...(vendor === undefined ? {} : { redirect: "error" as const }),
    })
        .then(async (response): Promise<unknown> => (response.ok ? response.json() : undefined))
        // A server that cannot be reached or returns invalid JSON falls back to its persisted list.
        .catch(() => undefined);
    // No llama.cpp, Ollama or LM Studio probes on the vendor's API.
    if (vendor !== undefined) {
        return vendor.rows(await reading);
    }
    const [body, props, lists] = await Promise.all([reading, servedProps(config, fetchImpl), nativeLists(config, fetchImpl)]);
    const parsed = ModelsResponseSchema.safeParse(body);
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
    const rows = parsed.data.data.map((entry) => {
        // Row's own number first (vLLM), then the model's on its server's own API (Ollama, LM Studio), then the
        // server-wide one (llama.cpp); absent means unknown downstream. Only the middle one can be an assumption.
        const served = native.get(entry.id);
        const reported = entry.max_model_len ?? (served?.contextWindow === undefined ? props.window : undefined);
        const model: ListedRow = {
            id: entry.id,
            label: entry.display_name ?? labelFor(entry.id),
            ...(reported === undefined
                ? { ...opt("contextWindow", served?.contextWindow), ...opt("contextWindowSource", served?.contextWindowSource) }
                : { contextWindow: reported, contextWindowSource: "reported" as const }),
            ...opt("contextWindowMax", served?.contextWindowMax),
            ...opt("servedBy", served?.servedBy),
            ...opt("voices", entry.supported_voices ?? undefined),
        };
        const produces = producesOf(entry, served?.produces);
        if (!isText(produces)) {
            model.produces = [...produces];
        }
        // Server-wide like the window: one llama-server serves one model, with one template. A template says nothing of a
        // model that writes no text, which no turn is offered to begin with.
        const helperOnly = makes(model, "text") ? helperOnlyOf(entry.id, props.toolCalls) : undefined;
        if (helperOnly !== undefined) {
            model.helperOnly = helperOnly;
        }
        return model;
    });
    return rows.toSorted((left, right) => compareUnrankedModelIds(left.id, right.id));
};

// The default is what a turn that names no model runs on, so it is the first row that can run one; a server serving
// only helper-only rows still names its first, which the turn's refusal then explains.
const servedOf = (rows: readonly ListedRow[]): EndpointModels => {
    const { models, others } = byKind(rows.map(({ voices: _voices, ...row }): Model => row));
    const head = models.find((model) => model.helperOnly === undefined && model.foldedInto === undefined) ?? models[0];
    return { models, ...(others.length === 0 ? {} : { others }), default: head?.id ?? "" };
};

// What a chat on this server opens on: the model its vendor's key is said to start on (key-providers.ts), while the
// server lists it and it can run a turn, else the list's own default. An id may arrive under a path (`models/…`), or be a
// second name for the row a picker lists.
const opensOn = ({ models, default: head }: EndpointModels, config: EndpointConfig): string => {
    const startsOn = keyProviderFor(config.baseUrl)?.startsOn;
    const start = models.find((model) => model.helperOnly === undefined && model.id.split("/").at(-1) === startsOn);
    return start?.foldedInto ?? start?.id ?? head;
};

export interface EndpointCatalogOptions {
    // Called when a read finds a different list of chat models from the one last persisted: a model pulled on the server after its card
    // was added, or a server that was down when it was. The translator renders its entries from these lists, so it has
    // to be told, or the new model is listed in the picker and refused by the proxy.
    readonly onChanged?: (id: string) => void;
}

const voicesIn = (rows: readonly ListedRow[]): ReadonlyMap<string, readonly string[]> =>
    new Map(rows.flatMap((row) => (row.voices === undefined || row.voices.length === 0 ? [] : [[row.id, row.voices] as const])));

const sameIds = (left: readonly Model[], right: readonly Model[]): boolean =>
    left.length === right.length && left.every((model, index) => model.id === right[index]?.id);

// fetchImpl is injectable so a test never reaches a live server; its default tolerates a self-signed cert on localhost
// only, since local model servers live there.
export const createEndpointCatalog = (
    persistDir: string,
    fetchImpl: typeof fetch = localTolerantFetch,
    options: EndpointCatalogOptions = {},
): EndpointCatalog => {
    // Only a list the server itself answered with is held, so the next read re-probes instead of pinning a stale list.
    const cache = cachedAsync<string, { readonly value: EndpointModels; readonly voices: ReadonlyMap<string, readonly string[]>; readonly discovered: boolean }>({
        ttlMs: MODELS_TTL_MS,
        keep: (read) => read.discovered,
    });
    const persistPath = (id: string): string => join(persistDir, `${id}.json`);

    // Parsed through the schema, not trusted: a record from an older daemon or a truncated write reads as nothing
    // known, never half-formed. Written atomically, so a crash mid-write can't leave the truncated record either.
    const persisted = (id: string) =>
        cacheFile<ListedRow[]>(persistPath(id), { parse: (raw) => z.array(ListedRowSchema).safeParse(raw).data, fallback: () => [] });

    const listOf = (id: string, config: EndpointConfig) =>
        cache.get(id, async () => {
            const discovered = await discover(config, fetchImpl);
            if (discovered.length > 0) {
                const value = servedOf(discovered);
                await mkdir(dirname(persistPath(id)), { recursive: true });
                const before = byKind(await persisted(id).read()).models;
                await persisted(id).update(() => discovered);
                if (!sameIds(before, value.models)) {
                    options.onChanged?.(id);
                }
                return { value, voices: voicesIn(discovered), discovered: true };
            }
            const held = await persisted(id).read();
            return { value: servedOf(held), voices: voicesIn(held), discovered: false };
        });

    return {
        voices: async (id, config, model) => (await listOf(id, config)).voices.get(model) ?? [],
        models: async (id, config, asked) => {
            if (asked?.fresh === true) {
                cache.drop(id);
            }
            const read = await listOf(id, config);
            // Stamped on the way out, never into the held or persisted list: an edit to the field reaches the next read,
            // however recently the server was asked what it serves.
            return { ...read.value, default: opensOn(read.value, config), models: withReasoning(read.value.models, config.reasoning) };
        },
        forget: async (id) => {
            cache.drop(id);
            await rm(persistPath(id), { force: true });
        },
    };
};
