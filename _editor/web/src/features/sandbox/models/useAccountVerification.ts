import { sandboxRef, sandboxScopeGuard } from "@intentic/extension-api";
import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import { KeyedProviderSchema } from "@intentic/sandbox-contract/schemas/providers/provider-subscriptions";
import { computed, onScopeDispose, watch } from "vue";
import { accountsOf, refreshConnections } from "../../../models/conversations/accounts/useChat-accounts";
import { translatorAccounts } from "../../../models/providers/providerAccounts";
import { accountFacts, accountState, routedAccountFacts } from "../../../models/providers/usage/usageStatus";

interface VerificationSeams {
    readonly refresh: () => Promise<void>;
    readonly needed: (provider: AgentProvider) => boolean;
    readonly shown: () => boolean;
}

const opened = sandboxRef<AgentProvider | undefined>(() => undefined);
const checking = sandboxRef(() => false);

const needsVerification = (provider: AgentProvider): boolean => {
    const routed = KeyedProviderSchema.safeParse(provider).data;
    const native = accountsOf(provider).map(accountFacts);
    const subscriptions = routed === undefined ? [] : (translatorAccounts.value[routed] ?? []).map(routedAccountFacts);
    return [...native, ...subscriptions].some((facts) => {
        const state = accountState(provider, facts);
        return state.kind === `blocked` && state.fix === `verify`;
    });
};

// Google returns no callback. A visible return means ask again, even if the provider panel is gone.
export const startVerificationWatch = ({
    refresh = () => refreshConnections(true),
    needed = needsVerification,
    shown = () => document.visibilityState === `visible`,
}: Partial<VerificationSeams> = {}): void => {
    const recheck = (): void => {
        if (opened.value === undefined || checking.value || !shown()) {
            return;
        }
        const same = sandboxScopeGuard();
        checking.value = true;
        // allow(silent-catch): a failed read leaves Verify in place and the next return tries again.
        void refresh().catch(() => undefined).finally(() => {
            if (same()) {
                checking.value = false;
            }
        });
    };
    window.addEventListener(`focus`, recheck);
    document.addEventListener(`visibilitychange`, recheck);
    watch(
        () => opened.value !== undefined && !needed(opened.value),
        (done) => {
            if (done) {
                opened.value = undefined;
            }
        },
        { immediate: true },
    );
    onScopeDispose(() => {
        window.removeEventListener(`focus`, recheck);
        document.removeEventListener(`visibilitychange`, recheck);
    });
};

export const useAccountVerification = (provider: () => AgentProvider, open = (url: string) => void window.open(url, `_blank`, `noopener,noreferrer`)) => ({
    openVerify: (url: string): void => {
        opened.value = provider();
        open(url);
    },
    checking: computed(() => checking.value && opened.value === provider()),
});
