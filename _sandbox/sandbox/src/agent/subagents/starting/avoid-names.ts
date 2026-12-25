import { providerLabel } from "@intentic/sandbox-contract/models/agent-catalog";
import { NATIVE_PROVIDERS } from "@intentic/sandbox-contract/models/provider-specs";
import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import { aiAccountKey } from "@intentic/sandbox-contract/schemas/members";
import { KeyedProviderSchema } from "@intentic/sandbox-contract/schemas/providers/provider-subscriptions";
import type { Services } from "../../../composition.js";
import { accountFactsOf } from "../../../usage/serviceability/serviceability.js";

// The accounts a parent keeps its child off, as it names them (their names in the providers listing, or their ids), read
// into the keys a conversation's list holds (access/avoided-accounts.ts). A name nothing connected answers to is refused
// with the names there are: taken as said, it would keep the child off nothing and nobody would hear so.

const PROVIDERS: readonly AgentProvider[] = [...new Set<AgentProvider>([...NATIVE_PROVIDERS, ...KeyedProviderSchema.options])];

interface Named {
    readonly key: string;
    readonly name: string;
    readonly provider: AgentProvider;
    readonly spellings: ReadonlySet<string>;
}

const connected = async (services: Services): Promise<readonly Named[]> => {
    const listed = await Promise.all(
        PROVIDERS.map(async (provider) => {
            try {
                return (await accountFactsOf(services, provider)).map((facts): Named => {
                    const key = aiAccountKey(provider, facts.account);
                    const name = facts.label ?? facts.account;
                    return { key, name, provider, spellings: new Set([key, name, facts.account].map((spelling) => spelling.toLowerCase())) };
                });
            } catch (error) {
                services.logger.warn({ err: error, provider }, "spawn: a provider's accounts could not be read, so a name of theirs is not known");
                return [];
            }
        }),
    );
    return listed.flat();
};

export const avoidedKeys = async (services: Services, names: readonly string[]): Promise<{ readonly keys: string[] } | { readonly refused: string }> => {
    const accounts = await connected(services);
    const keys = new Set<string>();
    for (const name of names) {
        const meant = accounts.filter((account) => account.spellings.has(name.trim().toLowerCase()));
        if (meant.length === 0) {
            const known = accounts.map((account) => `"${account.name}" (${providerLabel(account.provider)})`).join(", ");
            return { refused: `Nothing was started: no connected account is called "${name}". ${known === "" ? "None are connected." : `Connected: ${known}.`}` };
        }
        for (const { key } of meant) {
            keys.add(key);
        }
    }
    return { keys: [...keys] };
};
