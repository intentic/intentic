import type { AuditActor, AuditEvent } from "@intentic/sandbox-contract/schemas/audit";
import { opt } from "../opt.js";

/* THE WALLET IN THE AUDIT TRAIL (2026-12-21). Every payment the gate decides is a record on the hash-chained trail
 * (audit/), beside the owner's change to the cap that decided it: signed, paid, uncertain, failed (it expired unused),
 * refused (policy, reach or signer), declined by the owner, or held for the owner's approval on the platform. The actor is
 * the conversation whose agent asked; what reconciling finds later is the sandbox's own record. A record names the amount,
 * the host and the recipient, never the request's body or the authorization's signature. */

export const WALLET_AUDIT_ACTIONS = {
    signed: "wallet.payment.signed",
    paid: "wallet.payment.paid",
    uncertain: "wallet.payment.uncertain",
    failed: "wallet.payment.failed",
    refused: "wallet.payment.refused",
    declined: "wallet.payment.declined",
    approvalRequired: "wallet.payment.approval_required",
} as const;
export type WalletAuditKind = keyof typeof WALLET_AUDIT_ACTIONS;

// What a record says of the payment; amount and recipient are absent only for a refusal made before the price was known.
export interface WalletAuditFacts {
    readonly host: string;
    readonly network: string;
    readonly amountUsd?: string | undefined;
    readonly payTo?: string | undefined;
    readonly paymentId?: string | undefined;
    readonly transaction?: string | undefined;
    // The refusal's type, or what made a payment uncertain, in a few words.
    readonly reason?: string | undefined;
    // How the payment was let through: unasked, the owner's card, the owner's yes on a queued need.
    readonly approval?: "unasked" | "card" | "need" | undefined;
    readonly approvalId?: string | undefined;
    // (2026-12-21) The protocol that carried the price where it is not x402: `mpp/usdc` or `mpp/solana`.
    readonly protocol?: string | undefined;
}

const OUTCOMES = {
    signed: undefined,
    paid: undefined,
    uncertain: "failed",
    failed: "failed",
    refused: "refused",
    declined: "refused",
    approvalRequired: "refused",
} as const satisfies Readonly<Record<WalletAuditKind, AuditEvent["outcome"]>>;

/** The actor a payment record names: the conversation that asked, or the sandbox where none vouched (or reconciling). */
export const walletActor = (conversationId: string | undefined, reason = "wallet"): AuditActor =>
    conversationId === undefined ? { kind: "system", reason } : { kind: "agent", conversationId };

/** One payment's record for the trail. Pure. */
export const walletAuditEvent = (kind: WalletAuditKind, actor: AuditActor, facts: WalletAuditFacts): AuditEvent => ({
    actor,
    action: WALLET_AUDIT_ACTIONS[kind],
    target: facts.host,
    ...opt("outcome", OUTCOMES[kind]),
    details: {
        network: facts.network,
        ...opt("amountUsd", facts.amountUsd),
        ...opt("payTo", facts.payTo),
        ...opt("paymentId", facts.paymentId),
        ...opt("transaction", facts.transaction),
        ...opt("reason", facts.reason),
        ...opt("approval", facts.approval),
        ...opt("approvalId", facts.approvalId),
        ...opt("protocol", facts.protocol),
    },
});
