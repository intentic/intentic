import type { EndpointConfig } from "@intentic/sandbox-contract/schemas/capabilities";
import type { Model } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { z } from "zod";
import { opt } from "../opt.js";
import { endpointHeaders, unversionedBase } from "./endpoint-config.js";

// The window each model on an Ollama or LM Studio server is served with, read from that server's own API: neither says
// it on /v1/models, and both choose it per model. A model that is loaded has a window the server reports. One that is
// not loaded yet gets its window when the first request loads it, and what that will be is either written down where
// the server can be asked (a Modelfile's num_ctx, OLLAMA_CONTEXT_LENGTH) or the server's own small default, which is
// then published as an assumption (endpoint-catalog.ts says why a guess beats silence here).
//
// Ollama, read at v0.40.21 and checked against a running one:
//   GET  /api/ps    every loaded model's `context_length`. Answers `{"models":[]}` with nothing loaded, which is also
//                   how a server is known to be Ollama.
//   POST /api/show  {model}: `model_info["<arch>.context_length"]` is what the weights were trained for, `parameters`
//                   is the Modelfile's text (a `num_ctx N` line when the model sets one), and `serving_context_length`
//                   is the window an unloaded model will get whenever something fixed says so (the Modelfile, or
//                   OLLAMA_CONTEXT_LENGTH), already clamped to the trained maximum. It is absent when nothing does:
//                   Ollama then picks by the GPU's memory when it loads the model, 4,096 under 24 GiB, 32,768 up to
//                   48 GiB and 262,144 above, and may step down again if that does not fit (server/routes.go,
//                   server/sched.go `nextLowerAutoNumCtx`). A cloud model (`remote_host`) is served at its full size.
// LM Studio (lmstudio.ai/docs/developer/rest/list):
//   GET /api/v1/models  per model `max_context_length` (trained) and `loaded_instances[].config.context_length`. An
//                       unloaded model loads with its Context Length default: the model's own (My Models ▸ gear), else
//                       the app's, which is 4,096 until somebody moves it. Neither is on the API before the load.

// What Ollama gives a model nobody configured, on the smallest GPU tier: the tier cannot be read from outside, and a
// window assumed too large is the silent truncation this exists to end.
const OLLAMA_DEFAULT_WINDOW = 4_096;
// LM Studio's Context Length default for a model whose slider nobody moved.
const LMSTUDIO_DEFAULT_WINDOW = 4_096;

// A server on this machine answers in milliseconds, and Ollama keeps its show answers cached; a model whose answer
// does not come in time stays unknown for this read and is asked again on the next.
const DETAIL_TIMEOUT_MS = 5_000;

const OllamaRunningSchema = z.object({
    models: z.array(z.object({ name: z.string(), model: z.string().optional(), context_length: z.number().positive().optional() })),
});
// model_info's keys are the weights' own metadata, named per architecture; only the two read here are parsed, and a
// trained length in a shape we don't know reads as not said.
const OllamaShowSchema = z.object({
    model_info: z.record(z.string(), z.unknown()).optional(),
    parameters: z.string().optional(),
    serving_context_length: z.number().optional(),
    remote_host: z.string().optional(),
    remote_model: z.string().optional(),
    capabilities: z.array(z.string()).optional(),
});
type OllamaShow = z.infer<typeof OllamaShowSchema>;
const TrainedLengthSchema = z.number().positive();
const LmStudioModelsSchema = z.object({
    models: z.array(
        z.object({
            key: z.string(),
            type: z.string().optional(),
            max_context_length: z.number().positive().nullish(),
            loaded_instances: z.array(z.object({ id: z.string(), config: z.object({ context_length: z.number().positive() }) })).optional(),
        }),
    ),
});

// What a native API says of one model: who serves it, the window it runs or will run with, what it was trained for, and
// what it gives back (models/endpoints/model-kinds.ts) where it says that and it is not plain text.
export interface NativeWindow {
    readonly servedBy: NonNullable<Model["servedBy"]>;
    readonly contextWindow?: number;
    readonly contextWindowSource?: NonNullable<Model["contextWindowSource"]>;
    readonly contextWindowMax?: number;
    readonly produces?: readonly string[];
}

// Ollama's capabilities (types/model/capability.go) and LM Studio's model types, as what a model gives back. Only a
// decision model and an embedding one are told by them: `image`, `audio` and `vision` are said of what a model reads too.
const GIVES_BACK: Readonly<Record<string, string>> = { completion: "text", llm: "text", decision: "decisions", embedding: "embeddings" };
const producesOf = (said: readonly string[] | undefined): readonly string[] | undefined => {
    const kinds = (said ?? []).flatMap((word) => GIVES_BACK[word] ?? []);
    return kinds.length === 0 ? undefined : kinds;
};

// One native route's answer, parsed where it arrives. Undefined is every way of not having it: a server that is the
// other program or neither, one that did not answer in time, a body in a shape we don't know.
const nativeRead = async <S extends z.ZodType>(
    schema: S,
    config: EndpointConfig,
    path: string,
    fetchImpl: typeof fetch,
    post?: { readonly body: string; readonly signal: AbortSignal },
): Promise<z.infer<S> | undefined> => {
    const headers: Record<string, string> = endpointHeaders(config);
    const init: RequestInit = { headers, signal: post?.signal ?? AbortSignal.timeout(DETAIL_TIMEOUT_MS) };
    if (post !== undefined) {
        headers["content-type"] = "application/json";
        init.method = "POST";
        init.body = post.body;
    }
    // allow(silent-catch): these native routes are Ollama's and LM Studio's only; any other server, or a slow one, simply has no windows to add.
    const response = await fetchImpl(`${unversionedBase(config.baseUrl)}${path}`, init).catch(() => undefined);
    if (response?.ok !== true) {
        return undefined;
    }
    // allow(silent-catch): a body that is not JSON fails the schema, the same "nothing known" as a missing route.
    return schema.safeParse(await response.json().catch(() => undefined)).data;
};

// The trained length sits under the architecture's name (`qwen3.context_length`); the first such key stands in where
// the architecture is not named.
const trainedMax = (info: OllamaShow["model_info"]): number | undefined => {
    if (info === undefined) {
        return undefined;
    }
    const named = info[`${String(info["general.architecture"])}.context_length`];
    return TrainedLengthSchema.safeParse(named ?? Object.entries(info).find(([key]) => key.endsWith(".context_length"))?.[1]).data;
};

// A Modelfile's `PARAMETER num_ctx N`, as /api/show prints it: one `name value` line per parameter, the last one winning.
const modelfileWindow = (parameters: string | undefined): number | undefined => {
    const values = [...(parameters ?? "").matchAll(/^\s*num_ctx\s+(\d+)\s*$/gmu)].map((match) => Number(match[1]));
    return values.findLast((value) => value > 0);
};

// What an Ollama model that is not loaded will be served with, from its /api/show.
const unloadedOllamaWindow = (show: OllamaShow): NativeWindow => {
    const max = trainedMax(show.model_info);
    const known = { servedBy: "ollama" as const, ...opt("contextWindowMax", max) };
    if ((show.remote_host ?? show.remote_model) !== undefined) {
        // Ollama's cloud runs it, at its full size, and nothing here can raise or lower that.
        return max === undefined ? known : { ...known, contextWindow: max, contextWindowSource: "reported" };
    }
    // An Ollama older than `serving_context_length` still prints the Modelfile, whose num_ctx it clamps the same way.
    const fixed = (show.serving_context_length ?? 0) > 0 ? show.serving_context_length : modelfileWindow(show.parameters);
    if (fixed !== undefined) {
        return { ...known, contextWindow: Math.min(fixed, max ?? fixed), contextWindowSource: "reported" };
    }
    return { ...known, contextWindow: Math.min(OLLAMA_DEFAULT_WINDOW, max ?? OLLAMA_DEFAULT_WINDOW), contextWindowSource: "assumed" };
};

const ollamaWindows = async (
    config: EndpointConfig,
    ids: readonly string[],
    running: z.infer<typeof OllamaRunningSchema>,
    fetchImpl: typeof fetch,
): Promise<Map<string, NativeWindow>> => {
    const loaded = new Map<string, number>();
    for (const model of running.models) {
        if (model.context_length !== undefined) {
            loaded.set(model.name, model.context_length);
            loaded.set(model.model ?? model.name, model.context_length);
        }
    }
    // Every model is asked, the loaded ones too: what its weights were trained for is what a larger window is capped at.
    // All at once under one deadline, so a server with fifty models costs one wait, not fifty.
    const signal = AbortSignal.timeout(DETAIL_TIMEOUT_MS);
    const windows = await Promise.all(
        ids.map(async (id): Promise<readonly [string, NativeWindow]> => {
            const show = await nativeRead(OllamaShowSchema, config, "/api/show", fetchImpl, { body: JSON.stringify({ model: id }), signal });
            const served = loaded.get(id);
            const produces = opt("produces", producesOf(show?.capabilities));
            if (served !== undefined) {
                const max = trainedMax(show?.model_info);
                return [id, { servedBy: "ollama", contextWindow: served, contextWindowSource: "reported", ...opt("contextWindowMax", max), ...produces }];
            }
            // No answer for a model the server lists: nothing is assumed of it, since it may be a cloud model or one
            // the server's environment sizes, and this read cannot tell.
            return [id, show === undefined ? { servedBy: "ollama" } : { ...unloadedOllamaWindow(show), ...produces }];
        }),
    );
    return new Map(windows);
};

// By every id a /v1/models row may carry: the model's key, and a loaded instance's own id.
const lmStudioWindows = (listed: z.infer<typeof LmStudioModelsSchema>): Map<string, NativeWindow> => {
    const windows = new Map<string, NativeWindow>();
    for (const model of listed.models) {
        const known = {
            servedBy: "lmstudio" as const,
            ...opt("contextWindowMax", model.max_context_length ?? undefined),
            ...opt("produces", producesOf(model.type === undefined ? undefined : [model.type])),
        };
        const instances = model.loaded_instances ?? [];
        for (const instance of instances) {
            windows.set(instance.id, { ...known, contextWindow: instance.config.context_length, contextWindowSource: "reported" });
        }
        const first = instances[0];
        if (first !== undefined) {
            windows.set(model.key, { ...known, contextWindow: first.config.context_length, contextWindowSource: "reported" });
            continue;
        }
        const ceiling = model.max_context_length ?? LMSTUDIO_DEFAULT_WINDOW;
        windows.set(model.key, { ...known, contextWindow: Math.min(LMSTUDIO_DEFAULT_WINDOW, ceiling), contextWindowSource: "assumed" });
    }
    return windows;
};

// Which program a server is, by the one list only it answers: asked while the models list is still on its way. Any
// other server answers 404 to both, and each parse stands on its own.
export interface NativeLists {
    readonly ollama: z.infer<typeof OllamaRunningSchema> | undefined;
    readonly lmStudio: z.infer<typeof LmStudioModelsSchema> | undefined;
}

export const nativeLists = async (config: EndpointConfig, fetchImpl: typeof fetch): Promise<NativeLists> => {
    const [ollama, lmStudio] = await Promise.all([
        nativeRead(OllamaRunningSchema, config, "/api/ps", fetchImpl),
        nativeRead(LmStudioModelsSchema, config, "/api/v1/models", fetchImpl),
    ]);
    return { ollama, lmStudio };
};

// Each listed model's window, by the id /v1/models gave it. Empty for a server that is neither program.
export const nativeWindows = async (
    config: EndpointConfig,
    ids: readonly string[],
    lists: NativeLists,
    fetchImpl: typeof fetch,
): Promise<ReadonlyMap<string, NativeWindow>> => {
    if (lists.ollama !== undefined) {
        return ollamaWindows(config, ids, lists.ollama, fetchImpl);
    }
    return lists.lmStudio === undefined ? new Map() : lmStudioWindows(lists.lmStudio);
};
