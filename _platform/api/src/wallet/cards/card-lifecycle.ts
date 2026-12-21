import type { CardCredentials, WalletCardIssueBody } from "@intentic/api-contract/ingress";
import { Prisma } from "@intentic/prisma";
import { type CardRail, cardLimitMinor } from "@intentic/sandbox-contract/protocol/cards/card-purchase";
import { walletApprovalDigest } from "@intentic/sandbox-contract/protocol/wallet/wallet-approval";
import type { Logger } from "pino";
import type { Config } from "../../config.js";
import { JOB_WALLET_CARDS, runExclusive } from "../../jobs-lock.js";
import { issuerOf } from "./card-issuers.js";
import { disconnectLinkQuietly } from "./card-link-account.js";
import { type CardKit, cardsEnabled, LinkDisconnected, RailError } from "./card-rails.js";
import { type CardRecord, type CardUpdate, cardSelect, isOpen, OPEN_STATUSES } from "./card-store.js";
import { issuingClient } from "./card-stripe.js";
import { approvalProblem } from "../wallet-rules.js";

/* A CARD FROM ITS APPROVAL TO ITS END (2026-12-21). The approval is spent and the row written in one serializable
 * transaction, as a payment's is (wallet-mint.ts), so one yes makes one card and two racing asks never both get one;
 * then the rail makes it (card-issuers.ts). A rail that refused gives the approval back; one whose answer was lost
 * leaves the row pending for a reconcile under the same idempotency key. A card lives `lifeMinutes` once live and is
 * cancelled at the rail when that runs out unspent: lazily on every read, and by the minute's sweep below. */

// A refusal the routes answer with this status, in the signer's words (wallet-mint.ts SignRefused).
export class CardRefused extends Error {
    constructor(
        readonly status: 400 | 403 | 404 | 409 | 428 | 503,
        message: string,
    ) {
        super(message);
        this.name = `CardRefused`;
    }
}

const SWEEP_EVERY_MS = 60_000;
const SWEEP_BATCH = 100;

// One card purchase as the sandbox asked for it, checked: the merchant's host the approval binds to.
export interface OpenRequest {
    readonly userId: string;
    readonly sandboxId: string;
    readonly body: WalletCardIssueBody & { readonly rail: CardRail; readonly currency: string };
    readonly merchantHost: string;
}

// Whether a passkey must carry every approval: any of the account's wallets asking for one asks it of cards too.
export const cardsRequirePasskey = async (kit: Pick<CardKit, "prisma">, userId: string): Promise<boolean> =>
    (await kit.prisma.wallet.count({ where: { userId, requirePasskey: true } })) > 0;

const sameRequest = (card: CardRecord, request: OpenRequest): boolean =>
    card.rail === request.body.rail &&
    card.merchantHost === request.merchantHost &&
    card.amountMinor === request.body.amountMinor &&
    card.currency === request.body.currency &&
    card.sandboxId === request.sandboxId;

// The card already made under this purchaseId, when it is this very purchase from this very sandbox; anything else under
// that id is refused.
export const isRepeatOf = (card: CardRecord, request: OpenRequest): CardRecord => {
    if (!sameRequest(card, request)) {
        throw new CardRefused(409, `purchase ${request.body.purchaseId} already names another card purchase; name this one anew`);
    }
    return card;
};

const existingFor = (kit: Pick<CardKit, "prisma">, userId: string, purchaseId: string) =>
    kit.prisma.walletCard.findUnique({ where: { userId_purchaseId: { userId, purchaseId } }, select: cardSelect });

const refuseApproval = (reason: string): never => {
    throw new CardRefused(428, `approval_required: ${reason}; the owner approves this card purchase on the platform (wallet.approve) and the sandbox asks again with its approvalId`);
};

// Postgres aborts one of two serializable transactions that read what the other wrote (Prisma's P2034). Run again,
// the loser reads the winner's row: the same purchase's card, or its approval spent.
const SERIALIZABLE_ATTEMPTS = 3;
const serializable = async <T>(run: () => Promise<T>, attemptsLeft = SERIALIZABLE_ATTEMPTS): Promise<T> => {
    try {
        return await run();
    } catch (error) {
        if (attemptsLeft > 1 && error instanceof Prisma.PrismaClientKnownRequestError && error.code === `P2034`) {
            return serializable(run, attemptsLeft - 1);
        }
        throw error;
    }
};

/* Spends the approval and writes the pending row together. The same purchaseId again answers its card: the same
 * purchase from the same sandbox is a retry whose answer was lost; anything else under that id is refused. */
export const openCard = async (kit: CardKit, request: OpenRequest): Promise<{ readonly card: CardRecord; readonly repeated: boolean }> => {
    const { body } = request;
    const requirePasskey = await cardsRequirePasskey(kit, request.userId);
    const digest = walletApprovalDigest({ kind: `card`, rail: body.rail, merchantHost: request.merchantHost, amountMinor: body.amountMinor, currency: body.currency });
    const repeatOf = (card: CardRecord) => ({ card: isRepeatOf(card, request), repeated: true });
    try {
        return await serializable(() => kit.prisma.$transaction(
            async (tx) => {
                const held = await tx.walletCard.findUnique({ where: { userId_purchaseId: { userId: request.userId, purchaseId: body.purchaseId } }, select: cardSelect });
                if (held !== null) {
                    return repeatOf(held);
                }
                const approval = await tx.walletApproval.findFirst({
                    where: { id: body.approvalId, userId: request.userId },
                    select: { id: true, kind: true, digest: true, method: true, expiresAt: true, spentAt: true, sandboxId: true },
                });
                const problem = approvalProblem(approval, { kind: `card`, digest, requirePasskey, now: kit.now });
                if (problem !== undefined || approval === null) {
                    return refuseApproval(`the approval given does not release this card: ${problem ?? `it is not this account's`}`);
                }
                // A yes given on one sandbox's card makes no card for another.
                if (approval.sandboxId !== request.sandboxId) {
                    return refuseApproval(`the approval given was made for another sandbox's card`);
                }
                await tx.walletApproval.update({ where: { id: approval.id }, data: { spentAt: kit.now } });
                const card = await tx.walletCard.create({
                    data: {
                        userId: request.userId,
                        rail: body.rail,
                        status: `pending`,
                        merchantHost: request.merchantHost,
                        merchantUrl: body.merchantUrl,
                        amountMinor: body.amountMinor,
                        limitMinor: cardLimitMinor(body.amountMinor, kit.config.walletCards.bufferPercent),
                        currency: body.currency,
                        // A pending card waits at most a card's life for its rail (and Link for the owner's yes there).
                        expiresAt: new Date(kit.now.getTime() + kit.config.walletCards.lifeMinutes * 60_000),
                        purchaseId: body.purchaseId,
                        approvalId: approval.id,
                        approved: approval.method === `passkey` ? `passkey` : `session`,
                        sandboxId: request.sandboxId,
                        conversationId: body.conversationId ?? null,
                    },
                    select: cardSelect,
                });
                return { card, repeated: false };
            },
            { isolationLevel: `Serializable` },
        ));
    } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === `P2002`) {
            // The same purchase raced itself in: the winner's row answers both.
            const winner = await existingFor(kit, request.userId, body.purchaseId);
            if (winner !== null) {
                return repeatOf(winner);
            }
        }
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === `P2034`) {
            throw new CardRefused(503, `another card purchase was being written at the same moment; nothing was made, ask again`);
        }
        throw error;
    }
};

const write = (kit: CardKit, card: CardRecord, update: CardUpdate): Promise<CardRecord> =>
    Object.keys(update).length === 0 ? Promise.resolve(card) : kit.prisma.walletCard.update({ where: { id: card.id }, data: update, select: cardSelect });

// A rail that made nothing: the row fails and its approval is given back (and unlinked from it), so the owner's yes
// still stands for the purchase asked again under a new purchaseId.
const failCard = async (kit: CardKit, card: CardRecord, reason: string): Promise<CardRecord> => {
    const failed = await kit.prisma.walletCard.update({ where: { id: card.id }, data: { status: `failed`, reason, approvalId: null }, select: cardSelect });
    if (card.approvalId !== null) {
        await kit.prisma.walletApproval
            .update({ where: { id: card.approvalId }, data: { spentAt: null } })
            .catch((error: Error) => kit.logger.warn({ err: error, approvalId: card.approvalId }, `wallet card: an approval could not be given back`));
    }
    return failed;
};

const wordsOf = (error: Error): string => error.message.slice(0, 300);

export interface Served {
    readonly card: CardRecord;
    readonly credentials?: CardCredentials;
}

/* The rail makes the card for a row just opened. A refusal (or a Link wallet no longer connected) fails it; a lost
 * answer leaves it pending, saying so. Credentials are answered, never written. */
export const issueCard = async (kit: CardKit, card: CardRecord, why: string | undefined): Promise<Served> => {
    try {
        const made = await issuerOf(card).issue(kit, card, why);
        const written = await write(kit, card, made.update);
        return made.credentials === undefined || written.status !== `live` ? { card: written } : { card: written, credentials: made.credentials };
    } catch (error) {
        if (error instanceof LinkDisconnected || (error instanceof RailError && error.kind === `refused`)) {
            return { card: await failCard(kit, card, wordsOf(error)) };
        }
        if (error instanceof RailError) {
            kit.logger.warn({ err: error, cardId: card.id }, `wallet card: the rail's answer was lost; the card is reconciled when next read`);
            return { card: await write(kit, card, { reason: `the card rail's answer was lost; reading the card again reconciles it` }) };
        }
        throw error;
    }
};

/* A card past its life, cancelled at the rail and marked: `expired` with what it was. Only a card still open moves
 * (a purchase authorized meanwhile has made it `used`). A rail that cannot be reached leaves the cancel owed: the row
 * is marked all the same (Issuing's authorizations are declined for it here), and the sweep cancels it later. */
const expireCard = async (kit: CardKit, card: CardRecord): Promise<CardRecord> => {
    let canceledAt: Date | null = kit.now;
    try {
        await issuerOf(card).cancel(kit, card);
    } catch (error) {
        canceledAt = null;
        kit.logger.warn({ err: error, cardId: card.id }, `wallet card: an expired card could not be cancelled at its rail yet`);
    }
    const moved = await kit.prisma.walletCard.updateMany({
        where: { id: card.id, status: { in: [...OPEN_STATUSES] } },
        data: { status: `expired`, reason: card.status === `pending` ? `the card's time ran out before it was usable` : `its life ran out unspent`, railCanceledAt: canceledAt },
    });
    if (moved.count === 0 && canceledAt !== null) {
        await kit.prisma.walletCard.update({ where: { id: card.id }, data: { railCanceledAt: canceledAt } });
    }
    return kit.prisma.walletCard.findUniqueOrThrow({ where: { id: card.id }, select: cardSelect });
};

// The card as it stands now: one past its life expired. `reconcile` also asks the rail about a pending card (an
// Issuing create whose answer was lost, a Link request waiting for the owner): what a read naming the card does.
export const catchUpCard = async (kit: CardKit, card: CardRecord, reconcile: boolean): Promise<CardRecord> => {
    if (!isOpen(card)) {
        return card;
    }
    if (card.expiresAt.getTime() <= kit.now.getTime()) {
        return expireCard(kit, card);
    }
    if (!reconcile || card.status !== `pending`) {
        return card;
    }
    return (await revealCard(kit, card)).card;
};

/* The card's details for the sandbox that asked: a pending card asked of its rail (it may have become live), a live
 * one read again. A rail failure leaves the row as it was. */
export const revealCard = async (kit: CardKit, card: CardRecord): Promise<Served> => {
    if (!isOpen(card)) {
        return { card };
    }
    try {
        const read = await issuerOf(card).reveal(kit, card);
        const written = await write(kit, card, read.update);
        const usable = written.status === `live` && written.expiresAt.getTime() > kit.now.getTime();
        return read.credentials === undefined || !usable ? { card: written } : { card: written, credentials: read.credentials };
    } catch (error) {
        if (error instanceof LinkDisconnected) {
            return { card };
        }
        if (error instanceof RailError) {
            kit.logger.warn({ err: error, cardId: card.id }, `wallet card: the rail could not be read`);
            return { card };
        }
        throw error;
    }
};

/* Cancels an open card by hand (the owner, or the sandbox giving it up unused): at the rail first, then the row. A
 * card already closed answers as it is. A rail that refuses or cannot be reached is a RailError for the route. */
export const cancelCard = async (kit: CardKit, card: CardRecord, reason: string): Promise<CardRecord> => {
    if (!isOpen(card)) {
        return card;
    }
    await issuerOf(card).cancel(kit, card);
    await kit.prisma.walletCard.updateMany({
        where: { id: card.id, status: { in: [...OPEN_STATUSES] } },
        data: { status: `canceled`, reason, railCanceledAt: kit.now },
    });
    return kit.prisma.walletCard.findUniqueOrThrow({ where: { id: card.id }, select: cardSelect });
};

// The account's cards, newest first: the ones named (by id or by the sandbox's purchaseId), or the latest. Each is
// caught up; one named is reconciled with its rail too.
export const cardsOf = async (kit: CardKit, userId: string, named: { readonly ids?: readonly string[] | undefined; readonly limit?: number | undefined }): Promise<CardRecord[]> => {
    const ids = named.ids === undefined ? undefined : [...named.ids];
    const rows = await kit.prisma.walletCard.findMany({
        where: ids === undefined ? { userId } : { userId, OR: [{ id: { in: ids } }, { purchaseId: { in: ids } }] },
        orderBy: { createdAt: `desc` },
        take: ids === undefined ? (named.limit ?? 20) : ids.length,
        select: cardSelect,
    });
    const caught: CardRecord[] = [];
    for (const row of rows) {
        // a handful of open cards at most: each a rail call only when it is due
        caught.push(await catchUpCard(kit, row, ids !== undefined));
    }
    return caught;
};

/* THE MINUTE'S SWEEP: open cards past their life expired and cancelled at the rail, and spent or expired cards whose
 * rail cancel is still owed cancelled. Exported for main.ts's scheduler and the suites. */
export const sweepWalletCards = async (kit: CardKit): Promise<{ readonly expired: number; readonly canceled: number }> => {
    const due = await kit.prisma.walletCard.findMany({
        where: { status: { in: [...OPEN_STATUSES] }, expiresAt: { lte: kit.now } },
        orderBy: { expiresAt: `asc` },
        take: SWEEP_BATCH,
        select: cardSelect,
    });
    for (const card of due) {
        // one rail call per card, a batch a minute
        await expireCard(kit, card);
    }
    const owed = await kit.prisma.walletCard.findMany({
        where: { status: { in: [`used`, `expired`] }, railCanceledAt: null, providerId: { not: null } },
        take: SWEEP_BATCH,
        select: cardSelect,
    });
    let canceled = 0;
    for (const card of owed) {
        try {
            // one rail call per card, a batch a minute
            await issuerOf(card).cancel(kit, card);
            await kit.prisma.walletCard.update({ where: { id: card.id }, data: { railCanceledAt: kit.now } });
            canceled += 1;
        } catch (error) {
            kit.logger.warn({ err: error, cardId: card.id }, `wallet card sweep: a card's cancel at its rail is still owed`);
        }
    }
    return { expired: due.length, canceled };
};

export const startWalletCardSweep = (prisma: CardKit["prisma"], config: Config, logger: Logger): void => {
    if (!cardsEnabled(config)) {
        return;
    }
    const tick = async (): Promise<void> => {
        try {
            await runExclusive(config, JOB_WALLET_CARDS, async () => {
                const swept = await sweepWalletCards({ config, prisma, logger, fetch, now: new Date() });
                if (swept.expired > 0 || swept.canceled > 0) {
                    logger.info(swept, `wallet cards: expired and cancelled the cards that were due`);
                }
            });
        } catch (error) {
            logger.error({ err: error }, `wallet cards: the sweep failed`);
        }
    };
    void tick();
    // allow(product-polling): a card's end is a moment, not an event. Neither Stripe nor Link says when a card's life
    // is over, and a Link card is stopped only by cancelling it at Link. One indexed read a minute, on one replica (the
    // advisory lock), and only on a platform that offers cards.
    setInterval(() => void tick(), SWEEP_EVERY_MS);
};

/* AN ACCOUNT GOING (account-erase.ts): its open cards cancelled at their rails, its Link grant revoked and its Issuing
 * cardholder switched off, each best-effort, before the rows cascade with the account. Stripe deletes no cardholder;
 * an inactive one can have no card used. */
export const releaseWalletCards = async (kit: CardKit, userId: string): Promise<void> => {
    if (!cardsEnabled(kit.config)) {
        return;
    }
    const open = await kit.prisma.walletCard.findMany({ where: { userId, status: { in: [...OPEN_STATUSES] } }, select: cardSelect });
    for (const card of open) {
        // the account's few open cards
        await cancelCard(kit, card, `the account was deleted`).catch((error: Error) =>
            kit.logger.warn({ err: error, cardId: card.id }, `account erase: an open card could not be cancelled at its rail`),
        );
    }
    await disconnectLinkQuietly(kit, userId);
    const account = await kit.prisma.walletCardAccount.findUnique({ where: { userId }, select: { stripeCardholderId: true } });
    if (account?.stripeCardholderId != null && kit.config.walletCards.stripeKey !== ``) {
        await issuingClient(kit.config, kit.fetch)
            .deactivateCardholder(account.stripeCardholderId)
            .catch((error: Error) => kit.logger.warn({ err: error, userId }, `account erase: the Issuing cardholder could not be switched off`));
    }
};
