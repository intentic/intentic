import type { WalletCardRow, WalletCardStatus } from "@intentic/api-contract/ingress";
import type { Prisma } from "@intentic/prisma";
import type { CardRail } from "@intentic/sandbox-contract/protocol/cards/card-purchase";

/* ONE CARD'S ROW (2026-12-21; prisma WalletCard). What the routes read and what each tier is answered. No column holds
 * a card's number or CVC: those are read from the rail each time they are served. */

export const cardSelect = {
    id: true,
    userId: true,
    rail: true,
    status: true,
    merchantHost: true,
    merchantUrl: true,
    amountMinor: true,
    limitMinor: true,
    currency: true,
    providerId: true,
    last4: true,
    brand: true,
    expMonth: true,
    expYear: true,
    expiresAt: true,
    purchaseId: true,
    approvalId: true,
    approved: true,
    sandboxId: true,
    conversationId: true,
    authorizedMinor: true,
    verificationAuths: true,
    spentMinor: true,
    merchantName: true,
    approvalUrl: true,
    reason: true,
    usedAt: true,
    railCanceledAt: true,
    createdAt: true,
} satisfies Prisma.WalletCardSelect;
export type CardRecord = Prisma.WalletCardGetPayload<{ select: typeof cardSelect }>;

// The statuses a card may still be charged, or become chargeable, in.
export const OPEN_STATUSES: readonly WalletCardStatus[] = [`pending`, `live`];
export const isOpen = (card: Pick<CardRecord, "status">): boolean => card.status === `pending` || card.status === `live`;

export const railOf = (card: Pick<CardRecord, "rail">): CardRail => (card.rail === `link` ? `link` : `issuing`);

const statusOf = (status: string): WalletCardStatus => {
    switch (status) {
        case `pending`:
        case `live`:
        case `used`:
        case `canceled`:
        case `expired`:
        case `failed`:
            return status;
        default:
            return `failed`;
    }
};

// The row as the contract spells it; absent columns are left out rather than sent as null.
export const cardRowOf = (card: CardRecord): WalletCardRow => {
    const row: WalletCardRow = {
        id: card.id,
        purchaseId: card.purchaseId,
        rail: railOf(card),
        status: statusOf(card.status),
        merchantHost: card.merchantHost,
        merchantUrl: card.merchantUrl,
        amountMinor: card.amountMinor,
        limitMinor: card.limitMinor,
        currency: card.currency,
        expiresAt: card.expiresAt.toISOString(),
        createdAt: card.createdAt.toISOString(),
        approved: card.approved === `passkey` ? `passkey` : `session`,
    };
    if (card.last4 !== null) {
        row.last4 = card.last4;
    }
    if (card.brand !== null) {
        row.brand = card.brand;
    }
    if (card.expMonth !== null) {
        row.expMonth = card.expMonth;
    }
    if (card.expYear !== null) {
        row.expYear = card.expYear;
    }
    if (card.usedAt !== null) {
        row.usedAt = card.usedAt.toISOString();
    }
    if (card.spentMinor !== null) {
        row.spentMinor = card.spentMinor;
    }
    if (card.merchantName !== null) {
        row.merchantName = card.merchantName;
    }
    if (card.approvalUrl !== null && card.status === `pending`) {
        row.approvalUrl = card.approvalUrl;
    }
    if (card.reason !== null) {
        row.reason = card.reason;
    }
    if (card.sandboxId !== null) {
        row.sandboxId = card.sandboxId;
    }
    if (card.conversationId !== null) {
        row.conversationId = card.conversationId;
    }
    return row;
};

// What a step on a card writes to its row: any of the columns a rail or a lifecycle step moves.
export type CardUpdate = Partial<
    Pick<
        CardRecord,
        | "status"
        | "providerId"
        | "last4"
        | "brand"
        | "expMonth"
        | "expYear"
        | "expiresAt"
        | "limitMinor"
        | "approvalUrl"
        | "reason"
        | "usedAt"
        | "spentMinor"
        | "merchantName"
        | "railCanceledAt"
    >
>;
