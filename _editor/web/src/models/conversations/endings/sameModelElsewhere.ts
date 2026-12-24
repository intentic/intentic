import { sameRelease } from "@intentic/sandbox-contract/models/model-order";
import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import { providerRunnable } from "../../providers/access";
import { keyedBeside, modelOptionsFor } from "../../providers/providerCatalog";
import { servesTurn } from "../../providers/usage/usageStatus";
import { runServing } from "../accounts/runServing";

/* THE SAME MODEL, STILL SERVED. A turn its API key refused (out of credit, removed, or refusing the model) was offered
   "another model", though the same model stood ready on the owner's own sign-ins: a key filed under Claude ran dry and
   the chat said Opus 5.5 was not available while three Claude accounts served it (2026-12-19). This is read off what the
   window knows now, never off the failure: the sign-in the key is filed under, whether it lists the same release, and
   whether a turn there would be served (runServing). It moves as the accounts' readings move, so a sign-in that runs
   out drops the offer and one that reopens brings it back.

   Only from a key onto its sign-in: a press never moves a chat onto per-token billing it was not already on. */

/** Where the conversation's model runs on instead. */
export interface ModelRoute {
    readonly provider: AgentProvider;
    readonly model: string;
}

/** What the answer is read off, handed in so the rule is tested without the stores. */
export interface ElsewhereFacts {
    // The sign-in the selected key is filed under; undefined when the selection is not a key.
    readonly family: AgentProvider | undefined;
    // Whether the person may run on that sign-in at all: connected, and shared with them.
    readonly runnable: (provider: AgentProvider) => boolean;
    // The models it lists.
    readonly options: (provider: AgentProvider) => readonly string[];
    // Whether a turn on that model there would be served now.
    readonly serves: (provider: AgentProvider, model: string) => boolean;
}

/** The same model on the sign-in the selected key is filed under, while a turn there would be served; else undefined. */
export const sameModelElsewhereOf = (model: string, facts: ElsewhereFacts): ModelRoute | undefined => {
    const { family } = facts;
    if (family === undefined || model === `` || !facts.runnable(family)) {
        return undefined;
    }
    const same = sameRelease(facts.options(family), model);
    return same !== undefined && facts.serves(family, same) ? { provider: family, model: same } : undefined;
};

// The models a provider lists for a chat.
const chatModels = (provider: AgentProvider): string[] => modelOptionsFor(provider).flatMap((option) => (option.helperOnly === undefined ? [option.value] : []));

/** For the pick a conversation holds (`provider`, `model`): the same model elsewhere, read off the live stores. */
export const sameModelElsewhere = (provider: AgentProvider, model: string): ModelRoute | undefined =>
    sameModelElsewhereOf(model, {
        family: keyedBeside(provider),
        runnable: providerRunnable,
        options: chatModels,
        // A key's switch lands on the sign-in's own default loop, as the picker's account rows read it (pickerAccounts.ts).
        serves: (target, same) => servesTurn(runServing({ provider: target, harness: `native`, model: same }).state),
    });

/**
 * The model a chat on the API key `from` runs as on `to` once the daemon has moved it there, where `to` is the sign-in the
 * key is filed under (the daemon's move off a refused key, key-move.ts): the same release as the sign-in's catalog spells
 * it, or the same id while that catalog lists nothing yet. Undefined for any other pair.
 */
export const modelOnKeySignIn = (from: AgentProvider, to: AgentProvider, model: string): string | undefined => {
    if (keyedBeside(from) !== to) {
        return undefined;
    }
    const options = chatModels(to);
    return sameRelease(options, model) ?? (options.length === 0 ? model : undefined);
};
