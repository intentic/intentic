import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import { KeyedProviderSchema } from "@intentic/sandbox-contract/schemas/providers/provider-subscriptions";
import { providerAccounts, translatorAccounts } from "./providerAccounts";

// A provider's connected accounts, by the id a pin or a turn names and the name every account row shows (PickerAccounts):
// its own sign-ins, and a routed provider's subscriptions, as the daemon lists both (serviceability.ts accountFactsOf).
export const connectedAccounts = (provider: AgentProvider): readonly { readonly id: string; readonly label: string }[] => {
    const keyed = KeyedProviderSchema.safeParse(provider);
    return [
        ...(providerAccounts.value[provider] ?? []).map((account) => ({ id: account.id, label: account.label })),
        ...(keyed.success ? translatorAccounts.value[keyed.data].map((account) => ({ id: account.name, label: account.label })) : []),
    ];
};

/**
 * What an account is called here. Undefined for one this window has no row for (its lists not read yet, an account since
 * disconnected, another sandbox's), which a surface says in words: the id is the sandbox's own and names nothing to a person.
 */
export const accountName = (provider: AgentProvider, account: string | undefined): string | undefined =>
    connectedAccounts(provider).find((connected) => connected.id === account)?.label;
