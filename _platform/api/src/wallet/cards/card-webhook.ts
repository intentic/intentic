import { z } from "zod";
import { issuerOf } from "./card-issuers.js";
import type { CardKit } from "./card-rails.js";
import { type CardRecord, cardSelect } from "./card-store.js";

/* ISSUING'S WEBHOOK, THE CARD'S LAST FENCE (2026-12-21). Stripe asks before every authorization on an Issuing card
 * (`issuing_authorization.request`, answered within two seconds:
 * https://docs.stripe.com/issuing/controls/real-time-authorizations) and is told yes only for a card this platform
 * made, live, inside its life, in its currency, unused, for at most what it may still take. One small authorization (at
 * most VERIFICATION_MAX_MINOR) is a merchant checking the card, not the purchase, as Stripe's single-use control also
 * reads one. The authorizations and transactions that follow mark the card used, record what the merchant took and
 * cancel the card at Stripe, which its single-use control should already have done. */

// A merchant's card check: an amount this small (minor units; one dollar, one euro) is not the purchase.
const VERIFICATION_MAX_MINOR = 100;

const cardIdOf = z.union([z.string(), z.object({ id: z.string() }).transform((card) => card.id)]);

export const AuthorizationSchema = z.object({
    id: z.string(),
    approved: z.boolean().nullish(),
    amount: z.number().int().nullish(),
    card: cardIdOf,
    merchant_data: z.object({ name: z.string().nullish() }).nullish(),
    pending_request: z.object({ amount: z.number().int(), currency: z.string() }).nullish(),
});
export type Authorization = z.infer<typeof AuthorizationSchema>;

export const TransactionSchema = z.object({
    id: z.string(),
    // Negative for a capture (money leaving the Issuing balance), positive for a refund, in the card's currency.
    amount: z.number().int(),
    type: z.string().nullish(),
    card: cardIdOf,
    merchant_data: z.object({ name: z.string().nullish() }).nullish(),
});
export type Transaction = z.infer<typeof TransactionSchema>;

// Whether an authorization of `amount` on this card is a card check rather than its purchase. A purchase itself that
// small is the purchase.
const isVerification = (card: Pick<CardRecord, "amountMinor">, amount: number): boolean => amount <= VERIFICATION_MAX_MINOR && card.amountMinor > VERIFICATION_MAX_MINOR;

const issuingCardOf = async (kit: Pick<CardKit, "prisma">, providerId: string): Promise<CardRecord | null> => {
    const card = await kit.prisma.walletCard.findUnique({ where: { providerId }, select: cardSelect });
    return card?.rail === `issuing` ? card : null;
};

export interface AuthorizationDecision {
    readonly approved: boolean;
    // Why, for the log: Stripe is told only yes or no.
    readonly why: string;
}

/* Yes or no to one authorization, in the database alone (two seconds is no time for another call). The row moves with
 * the yes, compare-and-set, so two authorizations racing for one card cannot both be told yes. */
export const decideAuthorization = async (kit: Pick<CardKit, "prisma" | "now">, authorization: Authorization): Promise<AuthorizationDecision> => {
    const request = authorization.pending_request;
    if (request === null || request === undefined) {
        return { approved: false, why: `no pending request to decide` };
    }
    const card = await issuingCardOf(kit, authorization.card);
    if (card === null) {
        return { approved: false, why: `a card this platform does not know` };
    }
    if (card.status !== `live`) {
        return { approved: false, why: `the card is ${card.status}` };
    }
    if (card.expiresAt.getTime() <= kit.now.getTime()) {
        return { approved: false, why: `the card's life ran out` };
    }
    if (request.currency.toLowerCase() !== card.currency) {
        return { approved: false, why: `${request.currency} is not the card's currency, ${card.currency}` };
    }
    if (isVerification(card, request.amount)) {
        const checked = await kit.prisma.walletCard.updateMany({ where: { id: card.id, status: `live`, verificationAuths: 0 }, data: { verificationAuths: 1 } });
        return checked.count === 1 ? { approved: true, why: `the merchant's card check` } : { approved: false, why: `a second card check` };
    }
    if (request.amount > card.limitMinor - card.authorizedMinor) {
        return { approved: false, why: `${request.amount} is over what the card may still take (${card.limitMinor - card.authorizedMinor})` };
    }
    const used = await kit.prisma.walletCard.updateMany({
        where: { id: card.id, status: `live`, usedAt: null },
        data: {
            status: `used`,
            usedAt: kit.now,
            authorizedMinor: card.authorizedMinor + request.amount,
            merchantName: authorization.merchant_data?.name ?? null,
        },
    });
    return used.count === 1 ? { approved: true, why: `the purchase` } : { approved: false, why: `the card was used meanwhile` };
};

// Cancels a spent card at Stripe once, recording it; a failure leaves it owed to the sweep (card-lifecycle.ts).
const cancelSpent = async (kit: CardKit, card: CardRecord): Promise<void> => {
    if (card.railCanceledAt !== null) {
        return;
    }
    try {
        await issuerOf(card).cancel(kit, card);
        await kit.prisma.walletCard.update({ where: { id: card.id }, data: { railCanceledAt: kit.now } });
    } catch (error) {
        kit.logger.warn({ err: error, cardId: card.id }, `wallet card: a spent card could not be cancelled at Stripe yet; the sweep tries again`);
    }
};

/* An authorization Stripe approved (created, or updated): the purchase happened on this card, whatever the row said
 * (Stripe may approve on its own when this webhook did not answer in time). A card check changes nothing. */
export const onAuthorizationRecorded = async (kit: CardKit, authorization: Authorization): Promise<void> => {
    if (authorization.approved !== true) {
        return;
    }
    const card = await issuingCardOf(kit, authorization.card);
    const amount = authorization.amount ?? authorization.pending_request?.amount ?? 0;
    if (card === null || isVerification(card, amount)) {
        return;
    }
    if (card.status !== `used` && card.status !== `failed`) {
        await kit.prisma.walletCard.update({
            where: { id: card.id },
            data: {
                status: `used`,
                usedAt: card.usedAt ?? kit.now,
                authorizedMinor: Math.max(card.authorizedMinor, amount),
                merchantName: card.merchantName ?? authorization.merchant_data?.name ?? null,
            },
        });
    }
    await cancelSpent(kit, card);
};

/* A transaction on the card: what the merchant took (a capture adds, a refund gives back), and the card is spent. Stripe
 * sends an event again until it is acknowledged, and sometimes after, so each transaction counts once, by its id; the row
 * is locked so two arriving together both count. */
export const onTransactionCreated = async (kit: CardKit, transaction: Transaction): Promise<void> => {
    const card = await issuingCardOf(kit, transaction.card);
    if (card === null) {
        return;
    }
    const taken = transaction.type === `refund` ? -Math.abs(transaction.amount) : Math.abs(transaction.amount);
    await kit.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM wallet_card WHERE id = ${card.id} FOR UPDATE`;
        const held = await tx.walletCard.findUnique({
            where: { id: card.id },
            select: { status: true, usedAt: true, spentMinor: true, merchantName: true, transactionIds: true },
        });
        if (held === null || held.transactionIds.includes(transaction.id)) {
            return;
        }
        await tx.walletCard.update({
            where: { id: card.id },
            data: {
                status: held.status === `failed` ? held.status : `used`,
                usedAt: held.usedAt ?? kit.now,
                spentMinor: Math.max(0, (held.spentMinor ?? 0) + taken),
                merchantName: held.merchantName ?? transaction.merchant_data?.name ?? null,
                transactionIds: [...held.transactionIds, transaction.id],
            },
        });
    });
    await cancelSpent(kit, card);
};
