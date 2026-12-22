import { loopOf, signedInHarness } from "@intentic/sandbox-contract/models/agent-catalog";
import type { Model } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { discoveredCatalog } from "../../agent/models/model-catalog.js";
import { unrankedCatalog } from "../../agent/models/model-discovery.js";
import type { CliProxyClient } from "../../agent/providers/translator.js";
import { type SignInDeps, signInsOf } from "../../agent/run/decide/signed-in-loop.js";
import type { Services } from "../../composition.js";
import { isChatModel, SEED_XAI_MODELS } from "../opencode/xai-models.js";
import { humanizeModelId } from "@intentic/sandbox-contract/models/model-label";
import type { CliParts } from "../vendor-cli/vendor-cli-slice.js";

/* Grok's picker catalog, from the sign-in its turns spend. It was OpenCode's list alone, which signed out is only its
   seed: a sandbox signed in through Grok Build or the translator was offered two retired models and nothing current
   (2026-12-22). One list, never a union: a union would promise a model the loop that runs cannot. */

export interface GrokCatalog {
    readonly models: () => Promise<{ models: Model[]; default: string }>;
}

const MODELS_TTL_MS = 60_000;

/** What the translator's own table lists for xAI, less the media models and what every credential's plan refused. */
export const createRoutedGrokCatalog = (cliProxy: Pick<CliProxyClient, "models" | "refusedModels">): GrokCatalog => {
    const catalog = discoveredCatalog({
        ttlMs: MODELS_TTL_MS,
        discover: async () => {
            const [listed, refused] = await Promise.all([
                cliProxy.models("grok").catch((): Model[] => []),
                cliProxy.refusedModels("grok").catch((): string[] => []),
            ]);
            return listed.filter((model) => isChatModel(model.id) && !refused.includes(model.id));
        },
        idOf: (model) => model.id,
        toStored: (models: readonly Model[]) => [...models],
        seed: SEED_XAI_MODELS.map((id): Model => ({ id, label: humanizeModelId(id) })),
        fromLive: unrankedCatalog,
        fromStored: unrankedCatalog,
    });
    return { models: catalog.models };
};

export type GrokCatalogDeps = SignInDeps &
    Pick<Services, "openCode"> & { readonly grokBuild: Pick<CliParts, "models">; readonly grokRouted: GrokCatalog };

/** The models of the loop a Grok turn that names none runs on. */
export const grokModels = async (services: GrokCatalogDeps): Promise<{ models: Model[]; default: string }> => {
    switch (loopOf("grok", signedInHarness("grok", "native", await signInsOf(services, "grok")))) {
        case "opencode":
            return services.openCode.xaiModels();
        case "vendor":
            return services.grokBuild.models.models();
        default:
            return services.grokRouted.models();
    }
};
