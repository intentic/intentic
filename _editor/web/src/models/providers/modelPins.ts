import { type ModelChoice, pinnedAccount } from "@intentic/sandbox-contract/models/model-pins";
import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import { KeyedProviderSchema } from "@intentic/sandbox-contract/schemas/providers/provider-subscriptions";
import { accessKnown, providerReady } from "./access";
import { modelLabelFor, providerDisplayLabel } from "./providerCatalog";
import { providerAccounts, translatorAccounts } from "./providerAccounts";
import { shortModelLabel } from "./shortModelLabel";

// Naming a stored pin, shared by the settings rows that keep one (Quick model, Agent runs, the automatic tier's
// cheaper model): all draw the list the user wrote, not the resolved one. A pin whose account is disconnected
// stays visible, greyed, rather than disappearing, so this describes what the resolver has already discarded.

// What a resolved choice is called, provider included: a label like "GPT-OSS 120B" doesn't name its vendor, and
// the account a click spends is the point. The provider leads, so the model's own brand word is not said twice.
export const modelChoiceLabel = (choice: ModelChoice): string => `${providerDisplayLabel(choice.provider)} · ${shortModelLabel(modelLabelFor(choice.provider, choice.model))}`;

// A provider's connected accounts, by the id a pin names and the name every account row shows (PickerAccounts): its own
// sign-ins, and a routed provider's subscriptions, as the daemon lists both (serviceability.ts accountFactsOf).
const connectedAccounts = (provider: AgentProvider): readonly { readonly id: string; readonly label: string }[] => {
    const keyed = KeyedProviderSchema.safeParse(provider);
    return [
        ...(providerAccounts.value[provider] ?? []).map((account) => ({ id: account.id, label: account.label })),
        ...(keyed.success ? translatorAccounts.value[keyed.data].map((account) => ({ id: account.name, label: account.label })) : []),
    ];
};

/** A provider's connected account ids, for the ladder to step over an entry whose account is gone (contract readyChain). */
export const connectedAccountIds = (provider: AgentProvider): readonly string[] => connectedAccounts(provider).map((account) => account.id);

/** The name of the account a pin names, where it names one this sandbox still has. */
export const pinAccountLabel = (choice: ModelChoice): string | undefined => {
    const account = pinnedAccount(choice);
    return account === undefined ? undefined : connectedAccounts(choice.provider).find((connected) => connected.id === account)?.label;
};

// Whether a pin names an account this sandbox no longer has. Never before the accounts have been read: an account
// nobody has looked at yet is no evidence of a missing one (describePin, below).
const accountGone = (choice: ModelChoice): boolean =>
    accessKnown.value && pinnedAccount(choice) !== undefined && pinAccountLabel(choice) === undefined;

export interface DescribedPin {
    readonly choice: ModelChoice | undefined;
    readonly label: string;
    readonly ready: boolean;
    // The account the pin names is gone: the run steps over it, and the row says so rather than "Not connected".
    readonly accountGone?: boolean;
}

// One entry of a stored list: the parsed pair when the list's own shape yielded one, raw text otherwise (two lists
// store `provider:model` keys, one stores full pins). A key that fails to parse still gets a row. Ready until the
// sandbox's accounts have been read (access.ts `accessKnown`): an account nobody has looked at yet is no evidence of a
// missing one, and every pin said "Not connected" in warning ink while the sandbox woke, then dropped it (2026-12-03).
// An entry naming the account that pays is named with it after the model ("Claude · Opus 5.5 · ada@acme.dev"), and is
// not ready once that account is gone.
export const describePin = (choice: ModelChoice | undefined, raw: string): DescribedPin => {
    if (choice === undefined) {
        return { choice: undefined, label: raw, ready: false };
    }
    const account = pinAccountLabel(choice);
    const gone = accountGone(choice);
    return {
        choice,
        label: account === undefined ? modelChoiceLabel(choice) : `${modelChoiceLabel(choice)} · ${account}`,
        ready: !accessKnown.value || (providerReady(choice.provider) && !gone),
        accountGone: gone,
    };
};
