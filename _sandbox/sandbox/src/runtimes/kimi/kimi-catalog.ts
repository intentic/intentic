import { writesTextByName } from "@intentic/sandbox-contract/models/endpoints/model-kinds";
import type { Model } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { discoveredCatalog } from "../../agent/models/model-catalog.js";
import { unrankedCatalog } from "../../agent/models/model-discovery.js";
import type { CliProxyClient } from "../../agent/providers/translator.js";

/* Kimi Code's picker catalog. */
export interface KimiCatalog {
    readonly models: () => Promise<{ models: Model[]; default: string }>;
}

const MODELS_TTL_MS = 60_000;

const SEED_KIMI_MODELS: readonly Model[] = [
    { id: "kimi-k3", label: "Kimi K3", efforts: ["low", "high", "max"] },
    { id: "kimi-k3.1-pro", label: "Kimi K3.1 Pro", efforts: ["low", "high", "max"] },
    { id: "kimi-k3-256k", label: "Kimi K3 256K", efforts: ["low", "high", "max"] },
    { id: "kimi-k2.7-code", label: "Kimi K2.7 Code", efforts: ["low", "high"] },
    { id: "kimi-k2.7-code-highspeed", label: "Kimi K2.7 Code HighSpeed", efforts: ["low", "high"] },
];

const isChatModel = (model: Model): boolean => writesTextByName(model.id);

// CLIProxyAPI publishes a set in registry order, not a preference order. Put the frontier generation first so
// the catalog's first row is also the default a turn receives when nothing was pinned.
const toCatalog = (models: readonly Model[]): { models: Model[]; default: string } => unrankedCatalog(models.filter(isChatModel));

export const createKimiCatalog = (cliProxy: Pick<CliProxyClient, "models" | "refusedModels">): KimiCatalog => {
    const catalog = discoveredCatalog({
        ttlMs: MODELS_TTL_MS,
        // The translator's definitions less the models the provider refused on every credential whose plan the
        // translator lists them for (translator-models.ts): the table offers tiers a plan does not include
        // (kimi-k3.1-pro-highspeed on a plan without it, 2026-12-18), and the picker that believes it offers a model
        // no turn on it can run. The same subtraction codex's catalog makes (codex-catalog.ts).
        discover: async () => {
            const [listed, refused] = await Promise.all([
                cliProxy.models("kimi").catch((): Model[] => []),
                cliProxy.refusedModels("kimi").catch((): string[] => []),
            ]);
            return listed.filter((model) => isChatModel(model) && !refused.includes(model.id));
        },
        idOf: (model) => model.id,
        toStored: (models: readonly Model[]) => [...models],
        seed: SEED_KIMI_MODELS,
        fromLive: toCatalog,
        fromStored: toCatalog,
    });
    return { models: catalog.models };
};
