import { loopOf, signedInHarness } from "@intentic/sandbox-contract/models/agent-catalog";
import type { Model } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { type SignInDeps, signInsOf } from "../../agent/run/decide/signed-in-loop.js";
import type { Services } from "../../composition.js";
import type { TranslatorCatalog } from "../../agent/models/translator-catalog.js";
import type { CliParts } from "../vendor-cli/vendor-cli-slice.js";

/* Grok's picker catalog, from the sign-in its turns spend. It was OpenCode's list alone, which signed out is only its
   seed: a sandbox signed in through Grok Build or the translator was offered two retired models and nothing current
   (2026-12-22). One list, never a union: a union would promise a model the loop that runs cannot. */

export type GrokCatalogDeps = SignInDeps &
    Pick<Services, "openCode"> & { readonly grokBuild: Pick<CliParts, "models">; readonly grokRouted: TranslatorCatalog };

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
