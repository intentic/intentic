import { SingleFlight, sleep } from "@intentic/base/async";
import { sandboxShallowRef, sandboxValue } from "@intentic/extension-api";
import { onScopeDispose } from "vue";
import { sandboxRpc } from "../../../client/sandbox/sandboxRpc";
import { supportsRoute } from "../../../client/sandbox/useDaemonRoutes";
import { refreshCapacity, refreshConnections, refreshTranslatorAccounts } from "../../../models/conversations/accounts/useChat-accounts";
import { translatorAccounts } from "../../../models/providers/providerAccounts";
import { accountState, routedAccountFacts } from "../../../models/providers/usage/usageStatus";
import { createVerifications, type VerificationAnswer, type Verifications, type VerifiedAccount } from "./verifications";

const wanted = ({ provider, name }: VerifiedAccount): boolean => {
    const row = translatorAccounts.value[provider].find((account) => account.name === name);
    const state = row === undefined ? undefined : accountState(provider, routedAccountFacts(row));
    return state?.kind === `blocked` && state.fix === `verify`;
};

const asksOne = (): boolean => supportsRoute(`translator.verification`);

// A sandbox from before it could be asked about one account hears of a finished verification only by measuring them all,
// which is asked once for every account that waits on it, and at a return alone.
const NEXT_RETURN_MS = 20 * 60_000;
const sweeps = sandboxValue(() => new SingleFlight<`all`, void>());
const ask = async (account: VerifiedAccount): Promise<VerificationAnswer> => {
    if (asksOne()) {
        return (await sandboxRpc.translator.verification(account)).verification;
    }
    await sweeps.value.run(`all`, () => refreshConnections(true));
    return wanted(account) ? `wanted` : `clear`;
};

const verifications = sandboxShallowRef<Verifications>(
    () =>
        createVerifications({
            ask,
            wanted,
            cleared: async () => {
                await Promise.all([refreshTranslatorAccounts(), refreshCapacity()]);
            },
            renewed: refreshTranslatorAccounts,
            shown: () => document.visibilityState === `visible`,
            wait: (ms, signal) => sleep(asksOne() ? ms : NEXT_RETURN_MS, { signal }),
        }),
    (left) => left.dispose(),
);
/** Asks about every account being verified whenever the reader comes back to this window, wherever in the app they are. */
export const startVerificationWatch = (): void => {
    const back = (): void => verifications.value.returned();
    window.addEventListener(`focus`, back);
    document.addEventListener(`visibilitychange`, back);
    onScopeDispose(() => {
        window.removeEventListener(`focus`, back);
        document.removeEventListener(`visibilitychange`, back);
    });
};

/** The accounts being verified in the open sandbox; read `.value` where it is drawn, since a switch replaces them. */
export const useAccountVerification = (): { readonly value: Verifications } => verifications;
