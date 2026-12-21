import { WalletNetworkSchema } from "@intentic/sandbox-contract/schemas/capabilities";
import { mintToken, revokeToken, tokenList } from "../world/apiTokens";
import { approveOnWallet, fundingFor, pinApprover, unpinApprover, walletHistory, walletStatus, withdrawFromWallet, writeWalletPolicy } from "../world/wallet";
import { approveCardPurchase, cancelCard, linkConnect, linkDisconnect, linkPoll, setCardholder, walletCards } from "../world/walletCards";
import { type PlatformRouter, refusePlatform } from "./serve";

// THE ACCOUNT'S KEYS: its API tokens, and the policy its wallet spends under (world/apiTokens.ts). Every token write answers
// with the list, which is the page's whole state.
export const tokenAnswers = {
    list: () => ({ tokens: tokenList() }),
    create: ({ label, scope }) => mintToken(label, scope) ?? refusePlatform(`You already hold 20 tokens; revoke one before making another.`, 429),
    revoke: ({ tokenId }) => {
        revokeToken(tokenId);
        return { tokens: tokenList() };
    },
} satisfies NonNullable<PlatformRouter[`token`]>;

// The wallet's owner side (world/wallet.ts): its caps, its standing and payments, its approvers, the owner's approvals, a
// withdrawal and where to add money; and its cards for one purchase each (world/walletCards.ts): the rails, the Issuing
// cardholder, the Link wallet's sign-in, a card cancelled. Nothing here signs anything or makes a card.
export const walletAnswers = {
    setPolicy: (policy) => writeWalletPolicy(policy),
    status: ({ network }) => walletStatus(network),
    history: ({ network, limit }) => ({ payments: walletHistory(network, limit) }),
    pinApprover: ({ cosign: _cosign, ...approver }) => pinApprover(approver) ?? refusePlatform(`A wallet holds at most 10 approvers; remove one first.`, 409),
    unpinApprover: ({ credentialId }) => {
        unpinApprover(credentialId);
        return { ok: true as const };
    },
    approve: ({ subject, cosign }) => {
        const cosigned = cosign !== undefined;
        const approval =
            subject.kind === `card`
                ? approveCardPurchase(cosigned)
                : approveOnWallet(subject.kind === `pin` ? undefined : WalletNetworkSchema.safeParse(subject.network).data, cosigned);
        return approval ?? refusePlatform(`This wallet asks a passkey for every approval.`, 403);
    },
    withdraw: ({ network, to, amountUsd, approvalId }) => {
        const row = withdrawFromWallet(network, to, amountUsd, approvalId);
        return typeof row === `string` ? refusePlatform(row, 412) : row;
    },
    fund: ({ network }) => fundingFor(network),
    cards: ({ limit }) => walletCards(limit),
    setCardholder: (input) => setCardholder(input),
    linkConnect: () => linkConnect(),
    linkPoll: () => linkPoll(),
    linkDisconnect: () => linkDisconnect(),
    cancelCard: ({ cardId }) => cancelCard(cardId) ?? refusePlatform(`No card is named "${cardId}".`, 404),
} satisfies NonNullable<PlatformRouter[`wallet`]>;
