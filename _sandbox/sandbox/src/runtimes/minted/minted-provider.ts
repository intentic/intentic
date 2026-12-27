import { join } from "node:path";
import { MINTED_PROVIDERS, type MintedProvider, mintedVariants, providerSpec } from "@intentic/sandbox-contract/models/provider-specs";
import { type Model, ModelSchema } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import type { errorMessage } from "@intentic/base/errors";
import type { Logger } from "pino";
import { z } from "zod";
import { authStateRelPath, type ProviderModule, providerAccountEntry } from "../../agent/providers/provider-module.js";
import type { Services } from "../../composition.js";
import { cacheFile } from "../../store/open-document.js";
import { metaLoginDriver } from "./meta-login.js";
import { createMintedCatalog, type MintedCatalog } from "./minted-catalog.js";
import { fileMintedStore, type MintedStore, readMintedCredentials } from "./minted-credentials.js";
import type { MintedLoginDriver } from "./minted-login.js";
import { zaiLoginDriver } from "./zai-login.js";
import { mintedAccountDoor } from "./minted-accounts.js";
import { ensureMuseCli } from "../muse/muse-cli.js";

// Everything a minted provider contributes to the daemon, written once and instantiated per provider: the Kimi shape
// (no adapter: each rides a loop another module brings) plus a credential of their own, since nothing else holds it. A
// factory rather than one file per provider, since two minted providers differ only in a seed list, a login driver and
// estate URLs; a third costs a spec row, a seed and a driver.

// Compile-time model floor per provider (not per estate, since estates sell the same line), the one per-provider fact
// off the spec row. `Record`, not a list, so a provider added without a floor is a compile error; going stale costs
// nothing since the live read always replaces it.
const SEED_MODELS: Record<MintedProvider, readonly Model[]> = {
    // Muse Code's own default leads (dev.meta.ai/docs/models, read 2026-12-22). The `-contributor` tier (same checkpoint,
    // discounted for training on prompts) is absent: that's a dashboard decision, not a picker default.
    meta: [
        { id: "muse-spark-1.3", label: "Muse Spark 1.3" },
        { id: "muse-wonder-1.0", label: "Muse Wonder 1.0" },
        { id: "muse-ember-1.1", label: "Muse Ember 1.1" },
    ],
    // The GLM Coding Plan's line (docs.z.ai/devpack/overview, read 2026-12-22). 5.3 stays beside 5.4, which Z.ai refuses
    // to a plan that does not include it yet.
    zai: [
        { id: "glm-5.4", label: "GLM-5.4" },
        { id: "glm-5.3", label: "GLM-5.3" },
        { id: "glm-5.3-flash", label: "GLM-5.3-Flash" },
    ],
};

// `Record`, not a lookup with a fallback: a provider without a driver would be a Connect button that throws when
// pressed, found by a user instead of the compiler.
const LOGIN_DRIVERS: Record<MintedProvider, MintedLoginDriver> = {
    meta: metaLoginDriver,
    zai: zaiLoginDriver,
};

// One provider's slice: its store, per-estate catalogs and sign-in, held together since a catalog must read its own
// store's credentials, not a second instance's.
export interface MintedProviderSlice {
    readonly store: MintedStore;
    // The accounts this daemon keeps itself, which `store` is too but on a runner: the ones whose usage it reads, since its
    // parent reads its own.
    readonly own: MintedStore;
    readonly login: MintedLoginDriver;
    // The catalog a turn on a given account must use, by estate: a shared cache would serve one estate's rows to the
    // other, and every turn on such a row would be refused by a host that never had that model.
    readonly catalogOf: (variant: string) => MintedCatalog;
    // The provider-level catalog the picker and readiness sweep read: the estate of the first connected account. A turn
    // naming no account is placed by the sandbox's one placement (placement.ts unnamedPlacement), and its route validates the
    // pick against the estate of the account it lands on (model-routes.ts resolveMintedRoute).
    readonly catalog: MintedCatalog;
}

// Every minted provider's slice, complete over MINTED_PROVIDERS by construction.
export type MintedSlices = Record<MintedProvider, MintedProviderSlice>;

export interface MintedSlice {
    readonly minted: MintedSlices;
}

export const createMintedSlice = (input: {
    readonly authRoot: string;
    readonly logger: Logger;
    // A provider's store as this daemon's turns read it: its own, or on a runner its parent's (runners/sign-ins/lent-stores.ts).
    readonly lent?: (provider: MintedProvider, own: MintedStore) => MintedStore;
}): MintedSlice => {
    const slices = MINTED_PROVIDERS.map((provider) => {
        const dir = join(input.authRoot, provider);
        const own = fileMintedStore({
            dir,
            provider,
            providerName: providerSpec(provider)?.label ?? provider,
            logger: input.logger,
        });
        const store = input.lent?.(provider, own) ?? own;
        const variants = mintedVariants(provider) ?? [];
        const catalogs = new Map<string, MintedCatalog>(
            variants.map((variant) => [
                variant.id,
                createMintedCatalog({
                    provider,
                    variant,
                    store,
                    seed: SEED_MODELS[provider],
                    // Beside the credentials rather than in a cache dir: the list is this estate's, and a disconnected
                    // provider's auth directory should take its catalogs with it.
                    file: cacheFile<Model[]>(join(dir, `models-${variant.id}.json`), {
                        parse: (raw) => z.array(ModelSchema).safeParse(raw).data,
                        fallback: () => [],
                    }),
                }),
            ]),
        );
        // The default estate's catalog, which is what an unconnected provider's picker row shows: its seed, under a
        // badge saying what connecting would cost.
        const fallback = catalogs.get(variants[0]?.id ?? "");
        if (fallback === undefined) {
            // Unreachable while the contract's own test holds (every minted row has at least one estate), and cheaper
            // to state than to thread an optional catalog through every reader.
            throw new Error(`${provider} has no sign-in estates on its spec row`);
        }
        const catalogOf = (variant: string): MintedCatalog => catalogs.get(variant) ?? fallback;
        const slice: MintedProviderSlice = {
            store,
            own,
            login: LOGIN_DRIVERS[provider],
            catalogOf,
            catalog: {
                // Read per call, never captured: which estate answers changes the moment an account is connected or
                // dropped.
                models: async () => {
                    const first = (await store.credentials())[0];
                    return await (first === undefined ? fallback : catalogOf(first.variant)).models();
                },
                // Every estate forgets together: a connect or disconnect changes which account is first, so forgetting
                // only the changed estate would leave the provider-level answer stale.
                forget: () => {
                    for (const catalog of catalogs.values()) {
                        catalog.forget();
                    }
                },
            },
        };
        return [provider, slice] as const;
    });
    return { minted: Object.fromEntries(slices) as MintedSlices };
};

// No adapter of its own: Z.ai rides the Claude Code loop, and Meta's own loop is Muse Code (runtimes/muse), an adapter
// that also serves endpoints, so it sits in the runtime table beside ACP's. What's left is what every provider owes: a
// catalog, a readiness rung, and its secrets-inventory rows; Meta adds the program its own loop runs.
// What a minted module reads: its own slice, and the logger its sign-in reports through.
export type MintedProviderDeps = Pick<Services, "accountUsage" | "authRoot" | "logger" | "minted" | "headroom" | "providerRefusals" | "hostHub" | "webextHub">;

// Whatever an install threw, as errorMessage reads it.
type Thrown = Parameters<typeof errorMessage>[0];

// Meta's key is a Muse Code key, so Muse Code is what a connected Meta account wants on this machine. Its licence grants
// no redistribution: the engine store takes it on demand (a turn, a connect, this boot), and an account on disk asks the
// owner's next rebuild to bake the same pin into their own image. Read from the file-backed store, never a live probe.
const metaExtras = (): Pick<ProviderModule<MintedProviderDeps>, "engines" | "packs" | "boot"> => ({
    engines: ["muse"],
    packs: async (services) => ((await readMintedCredentials(join(services.authRoot, "meta"))).length > 0 ? ["muse"] : []),
    boot: (services, role, logger) => {
        if (!role.container) {
            return;
        }
        void (async () => {
            if ((await services.minted.meta.store.list()).length > 0) {
                await ensureMuseCli();
            }
        })().catch((error: Thrown) => logger.warn({ err: error }, "muse: the Muse Code CLI could not be installed at boot"));
    },
});

export const mintedProviderModule = (provider: MintedProvider): ProviderModule<MintedProviderDeps> => {
    const module: ProviderModule<MintedProviderDeps> = {
        id: provider,
        accounts: mintedAccountDoor(provider),
        adapters: [],
        catalog: (services) => services.minted[provider].catalog.models(),
        // A stored credential is the whole of it: one directory listing, never a probe that spends a call against the
        // user's plan to check if the key still works.
        ready: async (services) => (await services.minted[provider].store.list()).length > 0,
        secretEntries: async (services) =>
            (await services.minted[provider].store.list()).map((account) =>
                providerAccountEntry(provider, providerSpec(provider)?.label ?? provider, account.id, account.label, authStateRelPath(provider)),
            ),
    };
    return provider === "meta" ? { ...module, ...metaExtras() } : module;
};

// Every minted provider's module, in spec order, so the runtime table's list stays one line however many of these
// there are.
export const MINTED_PROVIDER_MODULES: readonly ProviderModule<MintedProviderDeps>[] = MINTED_PROVIDERS.map(mintedProviderModule);
