import { endpointProvider, loopsOf } from "@intentic/sandbox-contract/models/agent-catalog";
import { ENDPOINT_KINDS, isKindOf } from "@intentic/sandbox-contract/policy/capabilities/capability-kinds";
import { keyProviderFor } from "@intentic/sandbox-contract/models/key-providers";
import { NATIVE_PROVIDERS } from "@intentic/sandbox-contract/models/provider-specs";
import { providersContract } from "@intentic/sandbox-contract/contracts/providers.contract";
import { implement } from "@orpc/server";
import type { Services } from "../../composition.js";
import type { OrpcContext } from "../../app-env.js";
import { isDecisionEntry } from "../../endpoints/local-model.js";
import { opt } from "../../opt.js";

export type ProvidersRoutesDeps = Pick<Services, "providerCatalogs" | "capabilities" | "providerReadiness">;

// What a chat can be addressed to here: the providers this box adds to the fixed native list, and any one provider's
// picker catalog (one route, replacing the five that differed only in their path).
// The provider in the path is closed to NATIVE_PROVIDERS by the contract, so the lookup below cannot miss,
// which is the point of closing it there rather than validating here.
//
// No error arm: each catalog resolves down to a seed floor and is never empty (each provider module's own
// catalog says how), so
// there is no "this provider has nothing" state to report. An endpoint's catalog CAN be empty and CAN name a
// capability that does not exist, which is why it kept its own route.
export const createProvidersRoutes = (services: ProvidersRoutesDeps) => {
    const i = implement(providersContract).$context<OrpcContext>();
    return {
        // The two capability kinds that mint a provider, and nothing else about them: every surface that offers a chat
        // a provider reads this, including the tiers that may drive a turn but not see what this box connects to.
        list: i.list.handler(async () => {
            const [capabilities, readiness] = await Promise.all([services.capabilities.list(), services.providerReadiness()]);
            const agents = capabilities.flatMap((capability) =>
                capability.kind === "agent" ? [{ id: capability.id, label: capability.config.name ?? capability.id }] : [],
            );
            const endpoints = capabilities.flatMap((capability) => {
                if (!isKindOf(capability, ENDPOINT_KINDS)) {
                    return [];
                }
                const id = endpointProvider(capability.id);
                // A vendor's own API is filed under the sign-in it is the alternative to, and a local model is nobody's.
                const beside = capability.kind === "endpoint" ? keyProviderFor(capability.config.baseUrl)?.beside : undefined;
                // Known from the entry itself, since its server may be asleep or still downloading when this is read.
                const produces = capability.kind === "localmodel" && isDecisionEntry(capability.config) ? ["decisions"] : undefined;
                return [{ id, label: capability.id, kind: capability.kind, ...opt("beside", beside), ...opt("produces", produces) }];
            });
            return {
                // The same gate a turn itself passes through, so a chat is never offered a provider the run would
                // refuse, nor told to connect one already connected.
                native: NATIVE_PROVIDERS.filter((provider) => readiness[provider]),
                agents,
                endpoints,
                // Every native provider, connected or not (the picker offers unconnected ones too), and each one this
                // listing adds: what this build can run each on, so an editor offers no loop this daemon lacks.
                loops: Object.fromEntries(
                    [...NATIVE_PROVIDERS, ...agents.map((agent) => agent.id), ...endpoints.map((endpoint) => endpoint.id)].map((provider) => [
                        provider,
                        [...loopsOf(provider)],
                    ]),
                ),
            };
        }),
        models: i.models.handler(({ input }) => services.providerCatalogs[input.provider].models()),
    };
};
