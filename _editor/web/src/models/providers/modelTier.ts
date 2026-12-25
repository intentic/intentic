import { familyOf, modelRungOf, releaseOf, tierRankOf } from "@intentic/sandbox-contract/models/model-order";
import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import { isLocalModelProvider } from "./providerCatalog";

/** How high in its vendor's range a model stands: 3 the frontier (Opus), 2 the everyday one (Sonnet), 1 the cheap end (Haiku). */
export type ModelTier = 1 | 2 | 3;

const TIERS: readonly ModelTier[] = [3, 2, 1];

/**
 * A model's tier, or undefined where its id says none. modelRungOf reads an id it cannot place as the frontier, which suits
 * a picker leading with a new flagship; drawn on a mark it would call a runtime's `default` or a small local model one.
 */
export const modelTierOf = (provider: AgentProvider, model: string | undefined): ModelTier | undefined => {
    if (model === undefined || isLocalModelProvider(provider) || (tierRankOf(familyOf(model)) < 0 && releaseOf(model).version.length === 0)) {
        return undefined;
    }
    return TIERS[modelRungOf(model)];
};
