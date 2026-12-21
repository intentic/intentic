import type { WalletApproval, WalletApprover, WalletCardsOwner, WalletOwnerStatus } from "@intentic/api-contract";
import type { CardRail } from "@intentic/sandbox-contract/protocol/cards/card-purchase";
import type { PasskeyCosign, PasskeyCosignChallenge } from "@intentic/sandbox-contract/protocol/s2s/passkey-cosign";
import { walletApprovalDigest, type WalletApprovalSubject } from "@intentic/sandbox-contract/protocol/wallet/wallet-approval";
import { type WalletNetwork, WalletNetworkSchema } from "@intentic/sandbox-contract/schemas/capabilities";
import { WALLET_USDC } from "@intentic/sandbox-contract/protocol/x402";
import { t } from "@intentic/ui/i18n";
import { ORPCError } from "@orpc/client";
import { inject, type InjectionKey } from "vue";
import { apiClient } from "../../lib/useApi";
import { queryClient } from "../../lib/queryPersistence";
import { readWalletCards } from "./cards/useWalletCards";
import { cosignWithPasskey, WalletPasskeyError } from "./walletPasskey";
import { walletKey } from "./walletKeys";

// THE OWNER'S YES ON THE WALLET, made on the platform (2026-12-21). Above the wallet's "without your approval" ceiling,
// or to a host off its list, the platform signs a payment only against an approval the owner made there, bound to the
// digest of exactly what the card showed (sandbox-contract protocol/wallet/wallet-approval.ts). So a card's Pay, a queued
// payment's Approve and a withdrawal all come here first: read the wallet (does it ask a passkey, which ones), run the
// passkey where it does, ask the platform for the approval, and hand its id to whatever carries the yes on. Anything
// that stops it on the way leaves the yes unsent, with the reason said where the press was. A card purchase (subject
// `card`) is approved the same way, every time, and moves on no network: whether it asks a passkey, and which, is read
// from the cards (api `wallet.cards`), never from one network's wallet.

// How long a read of the wallet answers an approval without asking again: long enough for a run of cards, short enough
// that a passkey just pinned or a switch just flipped is seen.
const STATUS_FRESH_MS = 30_000;

/** The wallet as it stands, read through the cache the wallet's page shares. */
const walletStatus = (network: WalletNetwork): Promise<WalletOwnerStatus> =>
    queryClient.fetchQuery({
        queryKey: walletKey(network, `status`),
        queryFn: () => apiClient.wallet.status({ network }),
        staleTime: STATUS_FRESH_MS,
    });

/** What an approval goes through: the platform, the passkey, and the host the passkeys are scoped to. */
export interface WalletApprovalDoors {
    readonly status: (network: WalletNetwork) => Promise<WalletOwnerStatus>;
    readonly cards: () => Promise<Pick<WalletCardsOwner, `requirePasskey` | `approvers`>>;
    readonly approve: (input: { sandboxId: string; item: string; subject: WalletApprovalSubject; cosign?: PasskeyCosign }) => Promise<WalletApproval>;
    readonly cosign: (challenge: PasskeyCosignChallenge, approvers: readonly WalletApprover[], rpId: string) => Promise<PasskeyCosign>;
    readonly rpId: () => string;
}

const BROWSER: WalletApprovalDoors = {
    status: walletStatus,
    cards: readWalletCards,
    approve: (input) => apiClient.wallet.approve(input),
    cosign: (challenge, approvers, rpId) => cosignWithPasskey(challenge, approvers, rpId),
    rpId: () => location.hostname,
};

/** Where a view's approvals go: the platform and this browser's passkeys, unless an ancestor (a suite) provides others. */
export const WALLET_APPROVAL_DOORS: InjectionKey<WalletApprovalDoors> = Symbol(`walletApprovalDoors`);

/** Refused before the platform was asked, in words a person reads. */
export class WalletApprovalRefused extends Error {}

/** The CAIP-2 network a card or a need names, whichever spelling it uses ("eip155:8453" or x402 v1's "base", "solana"). */
export const walletNetworkOf = (network: string): WalletNetwork | undefined => {
    const known = WALLET_USDC.find((entry) => entry.network === network || entry.v1Network === network);
    const parsed = WalletNetworkSchema.safeParse(known?.network);
    return parsed.success ? parsed.data : undefined;
};

export interface WalletApprovalAsk {
    /** The platform's id of the sandbox the yes was given in, or "platform" for a withdrawal. */
    readonly sandboxId: string;
    /** The card's request id, the need's id, the withdrawal form's own. */
    readonly item: string;
    readonly subject: WalletApprovalSubject;
}

const networkOfSubject = (subject: WalletApprovalSubject): WalletNetwork => {
    const network = subject.kind === `payment` || subject.kind === `withdraw` ? walletNetworkOf(subject.network) : undefined;
    if (network === undefined) {
        throw new WalletApprovalRefused(t(`wallet.approve.unknownNetwork`));
    }
    return network;
};

// Whether an approval of `subject` must carry a passkey, and which ones may give it: a card's from the cards, anything
// else's from the wallet on the network it moves on.
const policyOf = (subject: WalletApprovalSubject, doors: WalletApprovalDoors): Promise<Pick<WalletOwnerStatus, `requirePasskey` | `approvers`>> =>
    subject.kind === `card` ? doors.cards() : doors.status(networkOfSubject(subject));

// The platform keeps one approval per (digest, sandbox, item). Made over the session it hands a standing one back and
// makes a new one once that is spent or lapsed; made with a passkey it never makes one again under an item it has seen
// (CONFLICT), since a co-signature names no time and could be replayed. So the first passkey ask for a card or need goes
// under its own id, and every later one in this page (its yes failed after the approval, the approval lapsed, the
// platform answered CONFLICT) under that id with a suffix, which the co-signature then binds as well.
const cosignedItems = new Set<string>();
const ITEM_MAX = 200;

const passkeyItem = (ask: WalletApprovalAsk, digest: string): string => {
    const asked = `${ask.sandboxId}\n${ask.item}\n${digest}`;
    if (!cosignedItems.has(asked)) {
        cosignedItems.add(asked);
        return ask.item;
    }
    const again = `#${Date.now()}`;
    return `${ask.item.slice(0, ITEM_MAX - again.length)}${again}`;
};

/**
 * The owner's approval of `subject`, from the platform: with their passkey where the wallet asks for one. Throws, with
 * the reason a person reads (`approvalRefusal`), when the wallet asks a passkey this browser cannot give, the person
 * cancels it, or the platform refuses.
 */
export const approveOnWallet = async (ask: WalletApprovalAsk, doors: WalletApprovalDoors = BROWSER): Promise<WalletApproval> => {
    const status = await policyOf(ask.subject, doors);
    const input = { sandboxId: ask.sandboxId, item: ask.item, subject: ask.subject };
    if (!status.requirePasskey) {
        return doors.approve(input);
    }
    const rpId = doors.rpId();
    const approvers = status.approvers.filter((approver) => approver.rpId === rpId);
    if (approvers.length === 0) {
        throw new WalletApprovalRefused(
            status.approvers.length === 0 ? t(`wallet.approve.noApprovers`) : t(`wallet.passkey.noneHere`, { host: rpId }),
        );
    }
    const digest = walletApprovalDigest(ask.subject);
    const item = passkeyItem(ask, digest);
    const cosign = await doors.cosign({ v: 1, sandbox: ask.sandboxId, item, digest }, approvers, rpId);
    try {
        return await doors.approve({ ...input, item, cosign });
    } catch (caught) {
        // This item's approval was made and spent or lapsed, perhaps in a page before this one: the next press asks
        // under a fresh item.
        if (caught instanceof ORPCError && caught.code === `CONFLICT`) {
            throw new WalletApprovalRefused(t(`wallet.approve.usedUp`), { cause: caught });
        }
        throw caught;
    }
};

/** `approveOnWallet` as a view asks it, through the doors its ancestors provide. Call it while the view sets up. */
export const useWalletApproval = (): ((ask: WalletApprovalAsk) => Promise<WalletApproval>) => {
    const doors = inject(WALLET_APPROVAL_DOORS, BROWSER);
    return (ask) => approveOnWallet(ask, doors);
};

/** The payment a card or a queued need showed, as the subject an approval binds to. */
export const paymentSubject = (payment: {
    readonly network: string;
    readonly payTo: string;
    readonly amountUsd: string;
    readonly host: string;
}): WalletApprovalSubject => ({
    kind: `payment`,
    network: walletNetworkOf(payment.network) ?? payment.network,
    payTo: payment.payTo,
    amountUsd: payment.amountUsd,
    host: payment.host,
});

/** A card purchase an offer or a queued need showed, as the subject an approval binds to: the card is made for it alone. */
export const cardSubject = (purchase: {
    readonly rail: CardRail;
    readonly merchantHost: string;
    readonly amountMinor: number;
    readonly currency: string;
}): WalletApprovalSubject => ({
    kind: `card`,
    rail: purchase.rail,
    merchantHost: purchase.merchantHost,
    amountMinor: purchase.amountMinor,
    currency: purchase.currency.toLowerCase(),
});

// The browser's words for a passkey the person closed or let time out (NotAllowedError), or one this browser refuses.
const CANCELLED = new Set([`NotAllowedError`, `AbortError`]);

/** Why an approval did not happen, as the card says it. */
export const approvalRefusal = (error: Error): string => {
    if (error instanceof WalletApprovalRefused || error instanceof WalletPasskeyError) {
        return error.message;
    }
    if (error instanceof DOMException && CANCELLED.has(error.name)) {
        return t(`wallet.approve.cancelled`);
    }
    if (error instanceof DOMException && error.name === `SecurityError`) {
        return t(`wallet.passkey.wrongHost`);
    }
    if (error instanceof ORPCError) {
        // The platform's own sentence, shown as it gave it; one that gave none is named by its code.
        return t(`wallet.approve.refused`, { reason: error.message.length > 0 ? error.message : error.code });
    }
    return t(`wallet.approve.failed`);
};
