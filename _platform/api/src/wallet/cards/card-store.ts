import { type WalletCardRow, type WalletCardStatus, WalletCardStatusSchema } from "@intentic/api-contract/ingress";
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
export const OPEN_STATUSES: WalletCardStatus[] = [`pending`, `live`];
export const isOpen = (card: Pick<CardRecord, "status">): boolean => OPEN_STATUSES.some((status) => status === card.status);

export const railOf = (card: Pick<CardRecord, "rail">): CardRail => (card.rail === `link` ? `link` : `issuing`);

// The row as the contract spells it; absent columns are left out rather than sent as null.
export const cardRowOf = (card: CardRecord): WalletCardRow => ({
    id: card.id,
    purchaseId: card.purchaseId,
    rail: railOf(card),
    status: WalletCardStatusSchema.safeParse(card.status).data ?? `failed`,
    merchantHost: card.merchantHost,
    merchantUrl: card.merchantUrl,
    amountMinor: card.amountMinor,
    limitMinor: card.limitMinor,
    currency: card.currency,
    expiresAt: card.expiresAt.toISOString(),
    createdAt: card.createdAt.toISOString(),
    approved: card.approved === `passkey` ? `passkey` : `session`,
    last4: card.last4 ?? undefined,
    brand: card.brand ?? undefined,
    expMonth: card.expMonth ?? undefined,
    expYear: card.expYear ?? undefined,
    usedAt: card.usedAt?.toISOString(),
    spentMinor: card.spentMinor ?? undefined,
    merchantName: card.merchantName ?? undefined,
    approvalUrl: card.status === `pending` ? (card.approvalUrl ?? undefined) : undefined,
    reason: card.reason ?? undefined,
    sandboxId: card.sandboxId ?? undefined,
    conversationId: card.conversationId ?? undefined,
});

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
