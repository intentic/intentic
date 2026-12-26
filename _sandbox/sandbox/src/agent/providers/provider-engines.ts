import { type EngineId, EngineIdSchema, ENGINE_IDS } from "@intentic/sandbox-contract/schemas/engines";
import type { Services } from "../../composition.js";
import { mintsEndpointProvider } from "../../endpoints/local-model.js";
import { providerPackWants, providerReadiness } from "./provider-registry.js";
import { translatorWanted } from "./translator.js";

// The engines the daily check keeps current (engines/engines.ts), read off what is connected: a vendor's own while an
// account of that vendor is here, by the packs its provider asks for.

// The ones no single vendor's account decides: any connected provider can be run on Claude Code or OpenCode, and Codex
// and the translator carry the accounts of others. The published image holds a copy of each, so until something is
// connected that copy is enough.
const SHARED: readonly EngineId[] = ["claude", "codex", "opencode", "translator"];

export const connectedEngines = async (services: Services): Promise<ReadonlySet<EngineId>> => {
    // A runner runs its parent's accounts, any of them, and holds none itself.
    if (services.runnerParent.current !== undefined) {
        return new Set(ENGINE_IDS);
    }
    const [packs, translator, ready, capabilities] = await Promise.all([
        providerPackWants(services),
        translatorWanted(services),
        providerReadiness(services),
        services.capabilities.list(),
    ]);
    const connected = packs.length > 0 || translator || Object.values(ready).includes(true) || capabilities.some(({ kind }) => mintsEndpointProvider(kind));
    const own = packs.flatMap((pack) => EngineIdSchema.safeParse(pack).data ?? []);
    return new Set([...(connected ? SHARED : []), ...own]);
};
