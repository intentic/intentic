import { z } from "zod";
import { discoveredCatalog } from "../../agent/models/model-catalog.js";
import { unrankedCatalog } from "../../agent/models/model-discovery.js";
import type { Config } from "../../env.config.js";
import { cacheFile } from "../../store/open-document.js";
import type { CliProxyClient } from "../../agent/providers/translator.js";
import { discoverGeminiModels, foldLevels, type GeminiEffortSource, type GeminiModel, SEED_GEMINI_MODELS } from "./gemini-models.js";

// Google-channel model catalog on the shared ladder; account-only, no API-key fallback, so the SEED_GEMINI_MODELS floor
// Persist model metadata and treat missing modalities as undiscovered.
export interface GeminiCatalog {
    // Google-channel models plus the default id, never empty.
    readonly models: () => Promise<{ models: GeminiModel[]; default: string }>;
    // What the translator serves; undefined when it has never listed a Google model, whatever `models` falls back to.
    readonly live: () => Promise<readonly GeminiModel[] | undefined>;
}

const MODELS_TTL_MS = 60_000;

// A row stored before efforts or token limits were read has none, which is a row with no effort choice and an unknown
// window, not a damaged one; the next discovery adds them.
const StoredFactsSchema = z.object({
    efforts: z.array(z.string()).optional(),
    contextWindow: z.number().int().positive().optional(),
    outputLimit: z.number().int().positive().optional(),
});

const isGeminiModel = (entry: unknown): entry is GeminiModel => {
    const model = entry as { id?: unknown; label?: unknown; inputModalities?: unknown };
    return (
        typeof model.id === "string" &&
        typeof model.label === "string" &&
        Array.isArray(model.inputModalities) &&
        model.inputModalities.every((modality) => typeof modality === "string") &&
        StoredFactsSchema.safeParse(entry).success
    );
};

// Each model's thinking scale off the translator's management catalog, the one place it publishes one.
const translatorEfforts =
    (cliProxy: Pick<CliProxyClient, "models"> | undefined): GeminiEffortSource =>
    async () =>
        new Map(cliProxy === undefined ? [] : (await cliProxy.models("gemini")).flatMap((model) => (model.efforts === undefined ? [] : [[model.id, model.efforts] as const])));

// The translator publishes an unranked set: Pro above Flash, and the newest frontier id the default, not its first. Each
// thinking level listed as its own id is marked folded into the row taking it as an effort (foldLevels), at read time so
// a stored list folds too; a default landing on a folded row (the bare `gemini-4-neon`) moves to the row pickers list.
const foldedCatalog = (models: readonly GeminiModel[]) => {
    const catalog = unrankedCatalog(foldLevels(models));
    return { models: catalog.models, default: catalog.models.find((model) => model.id === catalog.default)?.foldedInto ?? catalog.default };
};

export const createGeminiCatalog = (
    config: Config,
    persistPath: string,
    fetchImpl: typeof fetch = fetch,
    cliProxy?: Pick<CliProxyClient, "models" | "retiredModels">,
): GeminiCatalog => {
    const catalog = discoveredCatalog({
        ttlMs: MODELS_TTL_MS,
        // Less the models Google itself lists as retired, by their exact ids: the translator's table goes on naming them,
        // and an agent offered `paper-volcano-eap` as a model nothing meters ran a turn on it (2026-12-18).
        discover: async () => {
            if (config.translator.url === "") {
                return [];
            }
            const [listed, retired] = await Promise.all([
                discoverGeminiModels(config.translator.url, config.translator.token, fetchImpl, translatorEfforts(cliProxy)).catch((): GeminiModel[] => []),
                cliProxy?.retiredModels("gemini").catch((): string[] => []),
            ]);
            return (listed ?? []).filter((model) => retired?.includes(model.id) !== true);
        },
        idOf: (model) => model.id,
        store: cacheFile<GeminiModel[]>(persistPath, {
            parse: (raw) => (Array.isArray(raw) ? raw.filter(isGeminiModel) : undefined),
            fallback: () => [],
        }),
        toStored: (models) => [...models],
        seed: SEED_GEMINI_MODELS,
        fromLive: foldedCatalog,
        fromStored: foldedCatalog,
    });
    return { models: catalog.models, live: catalog.live };
};
