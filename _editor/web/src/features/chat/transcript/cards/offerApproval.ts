import { ref } from "vue";
import { useSandbox } from "../../../../client/sandbox/useSandbox";
import { approvalRefusal, useWalletApproval, type WalletApprovalAsk } from "../../../wallet/walletApproval";

/** The owner's yes to money leaving their wallet, made on the platform first (walletApproval.ts), as a card asks it:
 *  the approval's id, which goes with the yes, or undefined where something stopped it (no passkey, a cancelled one, the
 *  platform's refusal). The card then keeps waiting, with `refusal` under it. */
export const useOfferApproval = () => {
    const { activeSandboxId } = useSandbox();
    const approveOnWallet = useWalletApproval();
    const approving = ref(false);
    const refusal = ref<string | undefined>();
    const approvalFor = async (ask: Omit<WalletApprovalAsk, `sandboxId`>): Promise<string | undefined> => {
        refusal.value = undefined;
        const sandboxId = activeSandboxId.value;
        if (sandboxId === undefined) {
            return undefined;
        }
        approving.value = true;
        try {
            return (await approveOnWallet({ sandboxId, ...ask })).approvalId;
        } catch (caught) {
            refusal.value = approvalRefusal(caught instanceof Error ? caught : new Error(String(caught)));
            return undefined;
        } finally {
            approving.value = false;
        }
    };
    return { approving, refusal, approvalFor };
};
