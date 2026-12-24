import type { Model, OauthAccount } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import type { NativeProvider } from "@intentic/sandbox-contract/models/provider-specs";
import type { SecretInventoryEntry } from "@intentic/sandbox-contract/schemas/secrets";
import type { Logger } from "pino";
import type { Services } from "../../composition.js";
import type { ProviderDeps } from "../../runtimes/runtime-table.js";
import { accountFactsOf, type ServiceabilityDeps } from "../../usage/serviceability/serviceability.js";
import { mergeSupersededAccounts } from "./accounts/account-identity.js";
import type { BootRole, ProviderCatalog, ProviderModule, SharedProviderReads } from "./provider-module.js";

export type { ProviderCatalog } from "./provider-module.js";

// The shared surfaces every provider module feeds, each iterating the modules composition wired rather than a list of its
// own; the list itself is runtimes/runtime-table.ts. Every aggregate hands the modules what they read of the daemon.
type ProviderRegistry = ProviderDeps & Pick<Services, "cliProxy" | "providerModules">;

// Reads shared across modules per sweep, memoized so iterating them costs one round trip. Scoped to one sweep:
// outliving it would answer a later readiness check with stale sign-ins.
const sharedProviderReads = (services: Pick<Services, "cliProxy">): SharedProviderReads => {
    let translator: Promise<Awaited<ReturnType<Services["cliProxy"]["accounts"]>>> | undefined;
    return { translatorAccounts: () => (translator ??= services.cliProxy.accounts()) };
};

// Builds the catalog record every picker, comparison and routed-turn validation reads. `services` is late-bound since
// this record is itself one of its members.
export const providerCatalogsOf = (
    modules: readonly ProviderModule<ProviderDeps>[],
    services: () => ProviderDeps & ServiceabilityDeps,
): Record<NativeProvider, ProviderCatalog> => {
    const changes = createCatalogChangeLog();
    return Object.fromEntries(
        modules.map((module) => [
            module.id,
            {
                models: async () => {
                    const served = await servedModels(services(), module.id, module.catalog(services()));
                    const logger = services().logger;
                    if (logger !== undefined) {
                        changes.note(logger, module.id, served.models);
                    }
                    return served;
                },
            },
        ]),
    ) as Record<NativeProvider, ProviderCatalog>;
};

// A model leaving the picker (its grace window over, the plan refusing it, a fallback to the seed list) used to leave
// no trace: a chat pinned to it moved to the default and nobody could say when the row went. One line per provider per
// change of the ids served, naming what came and went; the first answer after boot is logged as the starting list.
export const createCatalogChangeLog = (): { readonly note: (logger: Pick<Logger, "info">, provider: string, models: readonly Model[]) => void } => {
    const last = new Map<string, ReadonlySet<string>>();
    return {
        note: (logger, provider, models) => {
            const ids = new Set(models.map((model) => model.id));
            const previous = last.get(provider);
            if (previous === undefined) {
                last.set(provider, ids);
                logger.info({ provider, models: [...ids] }, `model catalog: ${provider} serves ${ids.size} models`);
                return;
            }
            const added = [...ids].filter((id) => !previous.has(id));
            const removed = [...previous].filter((id) => !ids.has(id));
            if (added.length === 0 && removed.length === 0) {
                return;
            }
            last.set(provider, ids);
            logger.info(
                { provider, ...(added.length === 0 ? {} : { added }), ...(removed.length === 0 ? {} : { removed }), count: ids.size },
                `model catalog: ${provider} ${[added.length === 0 ? "" : `added ${added.join(", ")}`, removed.length === 0 ? "" : `removed ${removed.join(", ")}`].filter(Boolean).join("; ")}`,
            );
        },
    };
};

/* The models no connected account of a provider could run, by the plans' own refusals on file (provider-refusals.ts
   `plan`): one refused with no account named, since nothing says which account that was, and one every connected account
   was refused by name. Until 2026-12-23 no refusal named its account, so a model one account's plan lacked was hidden from
   every other account's turns for a day. The accounts are read only where a refusal names one, which is nearly never;
   accounts that cannot be read, or none connected, hide nothing by name, since any of them might run it. */
const unservedModels = async (services: ServiceabilityDeps, provider: NativeProvider): Promise<ReadonlySet<string>> => {
    const refusals = await services.providerRefusals.offPlan(provider);
    const everyone = refusals.flatMap(({ account, model }) => (account === undefined ? [model] : []));
    const named = refusals.filter(({ account }) => account !== undefined);
    if (named.length === 0) {
        return new Set(everyone);
    }
    const accounts = await accountFactsOf(services, provider).catch((error: Error) => {
        services.logger?.warn({ err: error, provider }, "model catalog: the accounts could not be read, so no model is hidden by the ones refused it");
        return [];
    });
    const refusedOn = (model: string): ReadonlySet<string | undefined> => new Set(named.flatMap((refusal) => (refusal.model === model ? [refusal.account] : [])));
    const byAll = named.map(({ model }) => model).filter((model) => accounts.length > 0 && accounts.every(({ account }) => refusedOn(model).has(account)));
    return new Set([...everyone, ...byAll]);
};

// Catalog minus models no connected account's plan runs (unservedModels), each until its refusal ends or is answered.
// Never empties the list or leaves the default on a refused row. Only a model the plan does not cover at all is dropped:
// one whose allowance is spent comes back on its own, and every surface judges that from the accounts and the refusals on
// file (plan-pools.ts fleetCapacity), never from a mark on the catalog.
export const servedModels = async (
    services: ServiceabilityDeps,
    provider: NativeProvider,
    catalog: Promise<{ models: Model[]; default: string }>,
): Promise<{ models: Model[]; default: string }> => {
    const [served, refused] = await Promise.all([catalog, unservedModels(services, provider)]);
    const models = served.models.filter((model) => !refused.has(model.id));
    if (refused.size === 0 || models.length === 0) {
        return served;
    }
    return { models, default: refused.has(served.default) ? models[0]!.id : served.default };
};

// Report readiness for every native provider guarded by initialization.
export const providerReadiness = async (services: ProviderRegistry): Promise<Record<NativeProvider, boolean>> => {
    const shared = sharedProviderReads(services);
    const entries = await Promise.all(services.providerModules.map(async (module) => [module.id, await module.ready(services, shared)] as const));
    return Object.fromEntries(entries) as Record<NativeProvider, boolean>;
};

// Starts every module's boot tasks; fire-and-forget and best-effort, so a throw is only that module's log line. The
// daemon owning the workspace roots also merges superseded account rows into their survivors (account-identity.ts), the
// conversion that moves pins before a duplicate is forgotten; no other writer touches those stores at boot.
export const startProviderBoot = (services: ProviderRegistry & Pick<Services, "agents" | "automations">, role: BootRole, logger: Logger): void => {
    for (const module of services.providerModules) {
        try {
            module.boot?.(services, role, logger);
        } catch (error) {
            logger.warn({ err: error, provider: module.id }, "provider boot failed");
        }
    }
    if (role.roots) {
        const doors = Object.fromEntries(services.providerModules.flatMap((module) => (module.accounts === undefined ? [] : [[module.id, module.accounts(services)]])));
        void mergeSupersededAccounts(services, doors)
            .then((merged) => {
                if (merged.length > 0) {
                    logger.info({ merged }, "accounts: merged superseded sign-ins into the accounts that go on");
                }
            })
            .catch((error: unknown) => logger.warn({ err: error }, "accounts: merging superseded sign-ins failed"));
    }
};

// Pack names connected providers want baked in, in module order.
export const providerPackWants = async (services: ProviderRegistry): Promise<string[]> =>
    (await Promise.all(services.providerModules.map((module) => module.packs?.(services) ?? []))).flat();

// One provider's own connected accounts; a provider with no door answers with an empty list, which is a real state (a
// plain key, a container credential) and not an error. `list(false)` reads what is on file rather than re-measuring: a
// caller wanting fresh plan limits asks the headroom service, not this.
export const providerAccountsOf = async (services: ProviderRegistry, provider: NativeProvider): Promise<readonly OauthAccount[]> =>
    (await services.providerModules.find((module) => module.id === provider)?.accounts?.(services).list(false)) ?? [];


// Every provider's connected-account rows for the secrets inventory, in module order; derived, not hand-kept.
export const providerSecretEntries = async (services: ProviderRegistry): Promise<SecretInventoryEntry[]> => {
    const shared = sharedProviderReads(services);
    return (await Promise.all(services.providerModules.map((module) => module.secretEntries?.(services, shared) ?? []))).flat();
};
