import { providerLabel } from "@intentic/sandbox-contract/models/agent-catalog";
import { NATIVE_PROVIDERS } from "@intentic/sandbox-contract/models/provider-specs";
import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import type { TranslatorAccount } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { KeyedProviderSchema } from "@intentic/sandbox-contract/schemas/providers/provider-subscriptions";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { useAuth } from "../../../../client/auth/useAuth";
import { accountsOf } from "../../../../models/conversations/accounts/useChat-accounts";
import { translatorAccounts } from "../../../../models/providers/providerAccounts";
import { acpProviders, endpointProviders } from "../../../../models/providers/providerCatalog";
import { connectorNote } from "../../models/accountRows";
import { type AccountlessKind, aiAccountRows } from "./aiAccountOptions";

// The AI accounts connected here as the picker's rows (aiAccountOptions.ts), from the lists every account surface reads,
// loaded for the whole app whenever the daemon is reachable (loadAccountStatus): nothing is asked for here.

// The translator's subscriptions for a provider it routes; none for any other.
const routedOf = (id: AgentProvider): readonly TranslatorAccount[] => {
    const keyed = KeyedProviderSchema.safeParse(id);
    return keyed.success ? translatorAccounts.value[keyed.data] : [];
};

export function useAiAccountRows() {
    const t = useT();
    const { user } = useAuth();
    const notes = {
        endpoint: () => t(`sandbox.sandboxAccess.aiAccountsEndpoint`),
        agent: () => t(`sandbox.sandboxAccess.aiAccountsAgent`),
    } satisfies Record<AccountlessKind, () => string>;
    return computed(() =>
        aiAccountRows(
            {
                providers: NATIVE_PROVIDERS.map((id) => ({
                    id,
                    label: providerLabel(id),
                    native: accountsOf(id),
                    routed: routedOf(id),
                })),
                endpoints: endpointProviders.value,
                agents: acpProviders.value,
            },
            (kind) => notes[kind](),
            // Who connected each account, the reader as "you", as the Models page says it.
            (connectedBy) => connectorNote(connectedBy, user.value?.email),
        ),
    );
}
