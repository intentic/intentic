import type { WalletApprover, WalletOwnerStatus, WalletPaymentRow } from "@intentic/api-contract";
import { walletApprovalDigest } from "@intentic/sandbox-contract/protocol/wallet/wallet-approval";
import type { WalletNetwork } from "@intentic/sandbox-contract/schemas/capabilities";
import { normalizeUsd } from "@intentic/sandbox-contract/protocol/x402";
import { tabHandOff } from "@intentic/ui";
import { useQuery } from "@tanstack/vue-query";
import { computed, type MaybeRefOrGetter, toValue } from "vue";
import { apiClient } from "../../lib/useApi";
import { queryClient } from "../../lib/queryPersistence";
import { approveOnWallet } from "./walletApproval";
import { walletKey, walletKeys } from "./walletKeys";
import { cosignWithPasskey, createApproverKey } from "./walletPasskey";

// THE WALLET'S OWN PAGE, as reads and writes: its standing and its payments, read from the platform over the owner's
// session, and the four things the owner does to it there. Each write reads the wallet again, since what it changed
// (an approver, a balance) is the platform's to say.

// How many payments the page lists.
const HISTORY_LIMIT = 50;

/** The wallet on `network`, while `enabled` says the reader is its owner. */
export function useWallet(network: MaybeRefOrGetter<WalletNetwork>, enabled: MaybeRefOrGetter<boolean>) {
    const status = useQuery(
        {
            queryKey: computed(() => walletKey(toValue(network), `status`)),
            queryFn: (): Promise<WalletOwnerStatus> => apiClient.wallet.status({ network: toValue(network) }),
            enabled: computed(() => toValue(enabled)),
            staleTime: 30_000,
        },
        queryClient,
    );
    const history = useQuery(
        {
            queryKey: computed(() => walletKey(toValue(network), `history`)),
            queryFn: async (): Promise<readonly WalletPaymentRow[]> =>
                (await apiClient.wallet.history({ network: toValue(network), limit: HISTORY_LIMIT })).payments,
            enabled: computed(() => toValue(enabled)),
            staleTime: 30_000,
        },
        queryClient,
    );
    return {
        status,
        history,
        /** Reads both again: after a write, or when the owner asks. */
        refresh: (): Promise<void> => queryClient.invalidateQueries({ queryKey: walletKeys(toValue(network)) }),
    };
}

/** Makes a passkey on this device and pins it as an approver: two touches, one to make it, one to prove holding it. */
export const addApprover = async (options: {
    readonly label: string;
    readonly account: string;
    readonly approvers: readonly WalletApprover[];
}): Promise<WalletApprover> => {
    const rpId = location.hostname;
    const key = await createApproverKey({ rpId, account: options.account, exclude: options.approvers.map((approver) => approver.credentialId) });
    const label = options.label.trim();
    const made: WalletApprover = { ...key, publicKey: { ...key.publicKey }, rpId, createdAt: new Date().toISOString() };
    if (label !== ``) {
        made.label = label;
    }
    const digest = walletApprovalDigest({ kind: `pin`, credentialId: key.credentialId });
    const cosign = await cosignWithPasskey({ v: 1, sandbox: `platform`, item: key.credentialId, digest }, [made], rpId);
    const { createdAt: _unsent, ...pinned } = made;
    return apiClient.wallet.pinApprover({ ...pinned, cosign });
};

export const removeApprover = async (credentialId: string): Promise<void> => {
    await apiClient.wallet.unpinApprover({ credentialId });
};

/** The one withdrawal running for the account (workbench/operations): it outlives the form that started it. */
export const WITHDRAWAL = `account/wallet/withdraw`;

/** Moves `amountUsd` to the owner's own address `to`: the owner's approval of exactly that first, then the move. */
export const withdraw = async (network: WalletNetwork, to: string, amountUsd: string): Promise<WalletPaymentRow> => {
    const amount = normalizeUsd(amountUsd.trim().replace(/^\$/, ``));
    const address = to.trim();
    const approval = await approveOnWallet({
        sandboxId: `platform`,
        item: crypto.randomUUID(),
        subject: { kind: `withdraw`, network, to: address, amountUsd: amount },
    });
    const row = await apiClient.wallet.withdraw({ network, to: address, amountUsd: amount, approvalId: approval.approvalId });
    await queryClient.invalidateQueries({ queryKey: walletKeys(network) });
    return row;
};

/**
 * Where money is added: an on-ramp for this wallet, or a test faucet. The tab is opened in the press's own tick, which a
 * popup blocker allows, and sent to the page once the platform names it; `opened` is false when the browser opened none,
 * so the page offers the address as a link instead. A shell that holds no tab (the kit's heldTab.ts) is handed the address.
 */
export const openFunding = async (
    network: WalletNetwork,
): Promise<{ readonly url: string; readonly kind: `onramp` | `faucet`; readonly opened: boolean }> => {
    const handOff = tabHandOff();
    const tab = handOff === undefined ? window.open(`about:blank`, `_blank`) : null;
    try {
        const { url, kind } = await apiClient.wallet.fund({ network });
        if (tab !== null) {
            tab.opener = null;
            tab.location.replace(url);
        }
        handOff?.(url);
        return { url, kind, opened: tab !== null || handOff !== undefined };
    } catch (caught) {
        tab?.close();
        throw caught;
    }
};
