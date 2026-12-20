import { unstubbed } from "@intentic/testing";
import { NATIVE_PROVIDERS } from "@intentic/sandbox-contract/models/provider-specs";
import { SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import type { Services } from "../../../composition.js";

// The seams a routed turn reads to find its model (agent/run/turn/turn-routing.ts: a run role's pin, a role's ladder, the
// provider a job with no pin opens on) for a suite that drives the real turn doors with a turn naming a run role or a
// role, and pins nothing: settings at their defaults, no provider connected (so the turn keeps the wire's default), no
// endpoint, no role, an empty turn ledger. A suite that pins a model builds its own settings over these.
export const unpinnedRouting = (): Pick<Services, "sandboxSettings" | "providerReadiness" | "capabilities" | "roles" | "usage"> => ({
    sandboxSettings: unstubbed<Services["sandboxSettings"]>("sandboxSettings", { get: async () => SandboxSettingsSchema.parse({ nightHours: { daily: false } }) }),
    // SAFETY: every native provider is named, and the readiness record holds exactly those keys.
    providerReadiness: async () => Object.fromEntries(NATIVE_PROVIDERS.map((provider) => [provider, false])) as Awaited<ReturnType<Services["providerReadiness"]>>,
    capabilities: unstubbed<Services["capabilities"]>("capabilities", { list: async () => [] }),
    roles: unstubbed<Services["roles"]>("roles", { get: async () => undefined, list: async () => [] }),
    usage: unstubbed<Services["usage"]>("usage", { turns: async () => [] }),
});
