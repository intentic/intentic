import { mapPool } from "@intentic/base/async";
import type { OauthAccount } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { discoveredCatalog, type DiscoveredCatalogOptions } from "../../agent/models/model-catalog.js";

// ACP's session options describe one sign-in. Keep the lists separate for placement, even though the picker offers
// every model at least one sign-in can run. Only the combined catalog goes to disk. A fallback or graced model is
// never evidence that a particular free account offers it.
export interface AccountCatalog<Value> {
    readonly models: (account?: string) => Promise<Value>;
    readonly withModels: (rows: OauthAccount[]) => Promise<OauthAccount[]>;
    readonly forget: () => void;
}

export const accountCatalog = <Account extends { readonly id: string }, Item, Value>(
    options: Omit<DiscoveredCatalogOptions<Item, Item, Value, []>, "discover"> & {
        readonly accounts: () => Promise<readonly Account[]>;
        readonly discover: (account: Account) => Promise<readonly Item[]>;
    },
): AccountCatalog<Value> => {
    let offers = new Map<string, readonly Item[]>();
    const catalog = discoveredCatalog({
        ...options,
        discover: async () => {
            const previous = offers;
            const current = new Map<string, readonly Item[]>();
            const accounts = await options.accounts();
            // Each probe can start a CLI process. Bound the number running together, and keep connection order.
            await mapPool(accounts, 2, async (account) => {
                const items = await options.discover(account);
                if (items.length > 0) {
                    current.set(account.id, items);
                }
            });
            // A failed probe leaves this account's models unknown. A sign-out during a probe discards the whole batch.
            if (offers !== previous) {
                return [];
            }
            offers = current;
            const combined = new Map<string, Item>();
            for (const account of accounts) {
                for (const item of current.get(account.id) ?? []) {
                    const id = options.idOf(item);
                    if (!combined.has(id)) {
                        combined.set(id, item);
                    }
                }
            }
            return [...combined.values()];
        },
    });
    return {
        models: async (account) => {
            const all = await catalog.models();
            const own = account === undefined ? undefined : offers.get(account);
            return own === undefined ? all : options.fromLive(own);
        },
        withModels: async (rows) => {
            // A plain account listing normally needs no CLI. Warm the same cached catalog for a choice of free plans.
            if (rows.length > 1 && rows.some((row) => row.needsReauth !== true && (row.usage?.freeTier ?? row.freeTier) === true)) {
                await catalog.live();
            }
            return rows.map((row) => {
                const models = offers.get(row.id);
                return models === undefined ? row : { ...row, models: models.map(options.idOf) };
            });
        },
        forget: () => {
            offers = new Map();
            catalog.forget();
        },
    };
};
