import type { AuditActor, AuditEvent } from "@intentic/sandbox-contract/schemas/audit";
import { opt } from "../../opt.js";

/* CARD PURCHASES IN THE AUDIT TRAIL (2026-12-21), beside the wallet's payments (wallet-audit.ts): a card made (its last
 * four digits only), a card whose making is not known yet, used, cancelled, expired or failed, a purchase refused by
 * policy, reach or the platform, and one the owner declined. The actor is the conversation whose agent asked; what
 * reconciling finds later is the sandbox's own record. Never a card's number, CVC or expiry. */

export const CARD_AUDIT_ACTIONS = {
    issued: "wallet.card.issued",
    uncertain: "wallet.card.uncertain",
    used: "wallet.card.used",
    canceled: "wallet.card.canceled",
    expired: "wallet.card.expired",
    failed: "wallet.card.failed",
    refused: "wallet.card.refused",
    declined: "wallet.card.declined",
} as const;
export type CardAuditKind = keyof typeof CARD_AUDIT_ACTIONS;

export interface CardAuditFacts {
    readonly merchantHost: string;
    readonly rail: string;
    readonly amount: string;
    readonly currency: string;
    readonly purchaseId?: string | undefined;
    readonly cardId?: string | undefined;
    readonly last4?: string | undefined;
    readonly reason?: string | undefined;
    readonly approval?: "card" | "need" | undefined;
    readonly approvalId?: string | undefined;
}

const OUTCOMES = {
    issued: undefined,
    uncertain: "failed",
    used: undefined,
    canceled: undefined,
    expired: undefined,
    failed: "failed",
    refused: "refused",
    declined: "refused",
} as const satisfies Readonly<Record<CardAuditKind, AuditEvent["outcome"]>>;

/** One card purchase's record for the trail. Pure. */
export const cardAuditEvent = (kind: CardAuditKind, actor: AuditActor, facts: CardAuditFacts): AuditEvent => ({
    actor,
    action: CARD_AUDIT_ACTIONS[kind],
    target: facts.merchantHost,
    ...opt("outcome", OUTCOMES[kind]),
    details: {
        rail: facts.rail,
        amount: facts.amount,
        currency: facts.currency,
        ...opt("purchaseId", facts.purchaseId),
        ...opt("cardId", facts.cardId),
        ...opt("last4", facts.last4),
        ...opt("reason", facts.reason),
        ...opt("approval", facts.approval),
        ...opt("approvalId", facts.approvalId),
    },
});
