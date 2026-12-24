import type { TurnProfile } from "@intentic/sandbox-contract/schemas/agent";
import { opt } from "../../../opt.js";
import type { StoredProfile } from "../agents-store.js";
import { routingFor } from "../routing.js";

// Unnamed settings stay only on the same provider and model; another provider cannot inherit the last one's model.
// Provider, harness and account follow the one routing rule (conversations/registry/routing.ts). Read by a turn's
// `begin` (agents-registry.ts openedEntry) and by what a standing pick leaves the next turn (standing-pick.ts).
export const settingsOf = (existing: StoredProfile, profile: TurnProfile): StoredProfile => {
    const { provider, harness, account } = routingFor(existing, profile);
    // The role is the turn's own, never the last turn's: a turn naming none is an ordinary chat.
    const { account: _held, actsAs: _lastRole, model, effort, thinking, fast, ...kept } = existing;
    const sameProvider = existing.provider === provider;
    const sameModel = sameProvider && (profile.model === undefined || profile.model === model);
    return {
        ...kept,
        provider,
        harness,
        ...opt("model", sameProvider ? model : undefined),
        ...opt("effort", sameModel ? effort : undefined),
        ...opt("thinking", sameModel ? thinking : undefined),
        ...opt("fast", sameModel ? fast : undefined),
        ...opt("model", profile.model),
        ...opt("effort", profile.effort),
        ...opt("thinking", profile.thinking),
        ...opt("fast", profile.fast),
        ...opt("account", account),
        ...opt("actsAs", profile.actsAs),
    };
};
