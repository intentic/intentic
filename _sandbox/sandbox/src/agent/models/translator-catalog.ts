import { writesTextByName } from "@intentic/sandbox-contract/models/endpoints/model-kinds";
import type { Model } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { discoveredCatalog } from "./model-catalog.js";
import { unrankedCatalog } from "./model-discovery.js";
import type { CliProxyClient } from "../providers/translator.js";

export interface TranslatorCatalog {
    readonly models: () => Promise<{ models: Model[]; default: string }>;
}

const MODELS_TTL_MS = 60_000;

/**
 * What the translator's own table lists for a subscription it holds, less the models that write no text and those the
 * provider refused on every credential whose plan the translator lists them for (translator-models.ts): the table offers
 * tiers a plan does not include (kimi-k3.1-pro-highspeed on a plan without it, 2026-12-18), and the picker that believes
 * it offers a model no turn can run. The table is in registry order, so the newest frontier model is put first and is the
 * default. `seed` stands in while the translator is still booting, and is never kept over an answer.
 */
export const createTranslatorCatalog = (
    cliProxy: Pick<CliProxyClient, "models" | "refusedModels">,
    provider: "grok" | "kimi",
    seed: readonly Model[],
    isChatModel: (id: string) => boolean = writesTextByName,
): TranslatorCatalog => {
    const catalog = discoveredCatalog({
        ttlMs: MODELS_TTL_MS,
        discover: async () => {
            const [listed, refused] = await Promise.all([
                cliProxy.models(provider).catch((): Model[] => []),
                cliProxy.refusedModels(provider).catch((): string[] => []),
            ]);
            return listed.filter((model) => isChatModel(model.id) && !refused.includes(model.id));
        },
        idOf: (model) => model.id,
        toStored: (models: readonly Model[]) => [...models],
        seed,
        fromLive: unrankedCatalog,
        fromStored: unrankedCatalog,
    });
    return { models: catalog.models };
};
