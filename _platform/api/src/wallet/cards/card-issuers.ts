import { errorMessage } from "@intentic/base/errors";
import { type CardCredentials, CardCredentialsSchema } from "@intentic/api-contract/ingress";
import { type CardRail, formatMoney, merchantHostOf } from "@intentic/sandbox-contract/protocol/cards/card-purchase";
import { type CardKit, LinkDisconnected, RailError } from "./card-rails.js";
import { ApprovalLinkSchema, linkFailure, PaymentDetailsSchema, type SpendRequest, SpendRequestSchema } from "./card-link.js";
import { linkCall } from "./card-link-account.js";
import { type CardRecord, type CardUpdate, railOf } from "./card-store.js";
import { type IssuingCard, issuingClient } from "./card-stripe.js";

/* THE TWO CARD RAILS BEHIND ONE INTERFACE (2026-12-21). A CardIssuer makes the card for a pending row, reads its details
 * for the sandbox that asked (checking them against the purchase approved before handing them out), and cancels it.
 * Each answers what the row becomes; the lifecycle (card-lifecycle.ts) writes it. A RailError `refused` means nothing
 * was made; `uncertain` means something may have been, and is reconciled, never asked for anew. */

export interface IssueResult {
    readonly update: CardUpdate;
    readonly credentials?: CardCredentials;
}

export interface CardIssuer {
    readonly rail: CardRail;
    // Why this owner cannot have a card on the rail yet (no cardholder, no Link wallet), or undefined.
    readonly notReady: (kit: CardKit, userId: string) => Promise<string | undefined>;
    // Makes the card for a pending row whose approval was just spent. `why` is the agent's case, for Link to show.
    readonly issue: (kit: CardKit, card: CardRecord, why: string | undefined) => Promise<IssueResult>;
    // The card's details for the sandbox that asked, with what its row becomes: a pending card that became live (or
    // ended) at the rail, a live one read again. No credentials while it is not usable.
    readonly reveal: (kit: CardKit, card: CardRecord) => Promise<IssueResult>;
    // Cancels the card at the rail; a card already cancelled or ended there counts as done.
    readonly cancel: (kit: CardKit, card: CardRecord) => Promise<void>;
}

const lifeEnd = (kit: CardKit): Date => new Date(kit.now.getTime() + kit.config.walletCards.lifeMinutes * 60_000);

// Stripe keeps an idempotency key 24 hours: past this, replaying the create could make a second card.
const IDEMPOTENCY_WINDOW_MS = 23 * 3_600_000;

// The account's cardholder at Stripe, or undefined before one was set up.
export const cardholderIdOf = async (kit: Pick<CardKit, "prisma">, userId: string): Promise<string | undefined> =>
    (await kit.prisma.walletCardAccount.findUnique({ where: { userId }, select: { stripeCardholderId: true } }))?.stripeCardholderId ?? undefined;

/* What Stripe holds must be the card approved before its number leaves: active, in the purchase's currency, limited
 * to at most the row's limit over its whole life. */
const issuingCredentials = (card: CardRecord, held: IssuingCard): CardCredentials => {
    const limits = held.spending_controls?.spending_limits ?? [];
    const limited = limits.some((limit) => limit.interval === `all_time` && limit.amount <= card.limitMinor);
    if (held.status !== `active` || held.currency.toLowerCase() !== card.currency || !limited) {
        throw new RailError(`refused`, `the card at Stripe is not the one approved (status ${held.status}, ${held.currency}); its details are not served`);
    }
    const name = held.cardholder ?? ``;
    const parsed = CardCredentialsSchema.safeParse({ number: held.number, cvc: held.cvc, expMonth: held.exp_month, expYear: held.exp_year, name });
    if (!parsed.success) {
        throw new RailError(`uncertain`, `Stripe answered the card without a readable number, CVC or expiry`);
    }
    return parsed.data;
};

const issuingIssuer: CardIssuer = {
    rail: `issuing`,
    notReady: async (kit, userId) =>
        (await cardholderIdOf(kit, userId)) === undefined ? `no cardholder is set up for Issuing cards: the owner sets one up on the wallet page` : undefined,
    issue: async (kit, card) => {
        const cardholder = await cardholderIdOf(kit, card.userId);
        if (cardholder === undefined) {
            throw new RailError(`refused`, `no cardholder is set up for Issuing cards`);
        }
        const client = issuingClient(kit.config, kit.fetch);
        // Keyed by the row: a create whose answer was lost, made again, answers the same card.
        const made = await client.createCard({ cardholder, currency: card.currency, limitMinor: card.limitMinor, cardId: card.id });
        const update: CardUpdate = {
            providerId: made.id,
            last4: made.last4,
            brand: made.brand ?? null,
            expMonth: made.exp_month,
            expYear: made.exp_year,
            status: `live`,
            expiresAt: lifeEnd(kit),
            reason: null,
        };
        let details: IssuingCard;
        try {
            details = await client.readCard(made.id, true);
        } catch (error) {
            // The card exists and is live; its details are read when the sandbox asks for them.
            kit.logger.warn({ err: error, cardId: card.id }, `wallet card: the new card's details could not be read yet`);
            return { update };
        }
        try {
            return { update, credentials: issuingCredentials(card, details) };
        } catch (error) {
            // Not the card approved: it is cancelled rather than left live with nobody to use it.
            await client.cancelCard(made.id).catch((cancelError: Error) => kit.logger.error({ err: cancelError, cardId: card.id }, `wallet card: a mismatched card could not be cancelled`));
            throw error;
        }
    },
    reveal: async (kit, card) => {
        if (card.status === `pending` && card.providerId === null) {
            if (kit.now.getTime() - card.createdAt.getTime() > IDEMPOTENCY_WINDOW_MS) {
                return { update: {} };
            }
            return issuingIssuer.issue(kit, card, undefined);
        }
        if (card.status !== `live` || card.providerId === null) {
            return { update: {} };
        }
        const details = await issuingClient(kit.config, kit.fetch).readCard(card.providerId, true);
        return { update: {}, credentials: issuingCredentials(card, details) };
    },
    cancel: async (kit, card) => {
        // No id is no card anyone holds: an authorization on a card the platform does not know is declined.
        if (card.providerId !== null) {
            await issuingClient(kit.config, kit.fetch).cancelCard(card.providerId);
        }
    },
};

/* LINK */

const linkReady = async (kit: CardKit, userId: string): Promise<boolean> =>
    (await kit.prisma.walletCardAccount.findUnique({ where: { userId }, select: { linkAccessToken: true } }))?.linkAccessToken != null;

// Link shows the owner this when it asks them (its CLI wants at least 100 characters; the API a nonblank value): the
// agent's case, then the purchase's own facts.
const CONTEXT_MAX = 1000;
const linkContextOf = (card: CardRecord, why: string | undefined): string => {
    const facts = `One purchase of ${formatMoney(card.amountMinor, card.currency)} at ${card.merchantHost}, asked for by the owner's Intentic agent and approved by the owner on Intentic; this card is for that purchase only.`;
    const said = why?.trim() ?? ``;
    return (said === `` ? facts : `${said} (${facts})`).slice(0, CONTEXT_MAX);
};

const WAITING = new Set([`created`, `pending_approval`]);

// Link's approved request must be the purchase approved: this request, this amount and currency, this merchant's host,
// a card, still valid (as eve's paymentOrigins checks it).
interface LinkServed {
    readonly credentials: CardCredentials;
    // Link's own end of the card's validity, when it names one.
    readonly validUntil: Date | undefined;
}

const sameMerchant = (card: CardRecord, merchantUrl: string): boolean => {
    const merchant = merchantHostOf(merchantUrl);
    return `host` in merchant && merchant.host === card.merchantHost;
};

const samePurchase = (kit: CardKit, card: CardRecord, spend: SpendRequest, validUntil: Date | undefined): boolean =>
    spend.id === card.providerId &&
    spend.amount === card.amountMinor &&
    (spend.currency ?? ``).toLowerCase() === card.currency &&
    (spend.credential_type ?? `card`) === `card` &&
    sameMerchant(card, spend.merchant_url ?? ``) &&
    (validUntil === undefined || validUntil.getTime() > kit.now.getTime());

const linkCredentials = (kit: CardKit, card: CardRecord, spend: SpendRequest): LinkServed => {
    const until = spend.card?.valid_until ?? undefined;
    const validUntil = until === undefined ? undefined : new Date(until);
    if (!samePurchase(kit, card, spend, validUntil) || spend.card === null || spend.card === undefined) {
        throw new RailError(`refused`, `Link's approved request is not the purchase approved here (amount, currency, merchant or validity); its card is not served`);
    }
    const parsed = CardCredentialsSchema.safeParse({
        number: spend.card.number,
        cvc: spend.card.cvc,
        expMonth: spend.card.exp_month,
        expYear: spend.card.exp_year,
        name: spend.card.billing_address?.name ?? ``,
    });
    if (!parsed.success) {
        throw new RailError(`refused`, `Link answered the card without a readable number, CVC or expiry`);
    }
    return { credentials: parsed.data, validUntil };
};

const readSpend = async (kit: CardKit, card: CardRecord, withCard: boolean): Promise<SpendRequest> => {
    const answer = await linkCall(kit, card.userId, {
        method: `GET`,
        path: `/spend_requests/${encodeURIComponent(card.providerId ?? ``)}${withCard ? `?include=card` : ``}`,
        answer: SpendRequestSchema,
    });
    if (!answer.ok) {
        throw linkFailure(`to read the spend request`, answer);
    }
    return answer.data;
};

// The row of a card Link approved: live (for at most the card's life, and no longer than Link's own validity), with its
// details; or failed, and cancelled at Link, when what Link approved is not the purchase approved here.
const approvedOutcome = async (kit: CardKit, card: CardRecord, spend: SpendRequest): Promise<IssueResult> => {
    const read = spend.card === null || spend.card === undefined ? await readSpend(kit, card, true) : spend;
    let served: LinkServed;
    try {
        served = linkCredentials(kit, card, read);
    } catch (error) {
        await linkIssuer.cancel(kit, card).catch((cancelError: Error) => kit.logger.error({ err: cancelError, cardId: card.id }, `wallet card: a mismatched Link card could not be cancelled`));
        return { update: { status: `failed`, reason: errorMessage(error) } };
    }
    if (card.status === `live`) {
        return { update: {}, credentials: served.credentials };
    }
    const end = lifeEnd(kit);
    return {
        update: {
            status: `live`,
            last4: served.credentials.number.slice(-4),
            brand: read.card?.brand ?? null,
            expMonth: served.credentials.expMonth,
            expYear: served.credentials.expYear,
            expiresAt: served.validUntil !== undefined && served.validUntil.getTime() < end.getTime() ? served.validUntil : end,
            reason: null,
        },
        credentials: served.credentials,
    };
};

// The spend request statuses that end the card without one usable, and what the row then says.
const ENDED = new Map<string, CardUpdate>([
    [`denied`, { status: `failed`, reason: `the owner declined in Link` }],
    [`canceled`, { status: `failed`, reason: `the request was cancelled in Link` }],
    [`failed`, { status: `failed`, reason: `Link could not make the card` }],
    [`expired`, { status: `expired`, reason: `Link's approval window passed unanswered` }],
]);

// What the row becomes for a spend request in `spend.status`, with the card's details once approved.
const linkOutcome = async (kit: CardKit, card: CardRecord, spend: SpendRequest): Promise<IssueResult> => {
    const ended = ENDED.get(spend.status);
    if (ended !== undefined) {
        return { update: ended };
    }
    switch (spend.status) {
        case `created`:
        case `pending_approval`:
        case `submitted`:
            return { update: spend.approval_url === null || spend.approval_url === undefined ? {} : { approvalUrl: spend.approval_url } };
        case `requires_action`:
            return { update: { reason: `Link asks the owner to act in Link before it makes the card` } };
        case `approved`:
            return approvedOutcome(kit, card, spend);
        case `succeeded`:
            return { update: { status: `used`, usedAt: kit.now } };
        default:
            kit.logger.warn({ cardId: card.id, status: spend.status }, `wallet card: Link answered a spend request status this platform does not know`);
            return { update: {} };
    }
};

const linkIssuer: CardIssuer = {
    rail: `link`,
    notReady: async (kit, userId) => ((await linkReady(kit, userId)) ? undefined : `the Link wallet is not connected: the owner connects it on the wallet page`),
    issue: async (kit, card, why) => {
        const methods = await linkCall(kit, card.userId, { method: `GET`, path: `/payment-details`, answer: PaymentDetailsSchema });
        if (!methods.ok) {
            throw linkFailure(`to list the wallet's payment methods`, methods);
        }
        const method = methods.data.payment_details.find((candidate) => candidate.is_default === true) ?? methods.data.payment_details[0];
        if (method === undefined) {
            throw new RailError(`refused`, `the Link wallet holds no card to pay with`);
        }
        const request = {
            payment_details: method.id,
            credential_type: `card`,
            amount: card.amountMinor,
            currency: card.currency,
            context: linkContextOf(card, why),
            merchant_name: card.merchantHost,
            merchant_url: card.merchantUrl,
            request_approval: true,
            // Link's own: the same key twice is refused rather than answered, so a lost answer is never asked again.
            idempotency_key: card.id,
        };
        const buffer = card.limitMinor - card.amountMinor;
        let limitMinor = card.limitMinor;
        let created = await linkCall(kit, card.userId, {
            method: `POST`,
            path: `/spend_requests`,
            body: buffer > 0 ? { ...request, buffer_amount: buffer } : request,
            answer: SpendRequestSchema,
        });
        // buffer_amount is refused as unknown on accounts Link has not enabled it for: such a card takes the amount exactly.
        if (!created.ok && buffer > 0 && created.status === 400 && created.error.includes(`buffer_amount`)) {
            limitMinor = card.amountMinor;
            created = await linkCall(kit, card.userId, { method: `POST`, path: `/spend_requests`, body: request, answer: SpendRequestSchema });
        }
        if (!created.ok) {
            throw linkFailure(`the spend request`, created);
        }
        const spend = created.data;
        let approvalUrl = spend.approval_url ?? null;
        if (approvalUrl === null && WAITING.has(spend.status)) {
            const asked = await linkCall(kit, card.userId, {
                method: `POST`,
                path: `/spend_requests/${encodeURIComponent(spend.id)}/request_approval`,
                answer: ApprovalLinkSchema,
            }).catch((error: Error) => {
                kit.logger.warn({ err: error, cardId: card.id }, `wallet card: Link's approval link could not be asked for`);
                return undefined;
            });
            approvalUrl = asked?.ok === true ? asked.data.approval_link : null;
        }
        const made = { ...card, providerId: spend.id, limitMinor };
        const outcome = await linkOutcome(kit, made, spend);
        const update: CardUpdate = { providerId: spend.id, limitMinor, approvalUrl, ...outcome.update };
        return outcome.credentials === undefined ? { update } : { update, credentials: outcome.credentials };
    },
    reveal: async (kit, card) => {
        // A request whose answer was lost has no id to read; it ends with the card's life.
        if (card.providerId === null || (card.status !== `pending` && card.status !== `live`)) {
            return { update: {} };
        }
        return linkOutcome(kit, card, await readSpend(kit, card, card.status === `live`));
    },
    cancel: async (kit, card) => {
        if (card.providerId === null) {
            return;
        }
        let answer;
        try {
            answer = await linkCall(kit, card.userId, { method: `POST`, path: `/spend_requests/${encodeURIComponent(card.providerId)}/cancel`, answer: SpendRequestSchema });
        } catch (error) {
            // A wallet no longer connected holds no card anyone can read again from here.
            if (error instanceof LinkDisconnected) {
                return;
            }
            throw error;
        }
        if (answer.ok) {
            return;
        }
        if (answer.status >= 500) {
            throw linkFailure(`to cancel the spend request`, answer);
        }
        // Refused: a request already ended has nothing left to cancel.
        const now = await readSpend(kit, card, false);
        if (!WAITING.has(now.status) && now.status !== `approved` && now.status !== `requires_action`) {
            return;
        }
        throw linkFailure(`to cancel the spend request`, answer);
    },
};

export const ISSUERS = { issuing: issuingIssuer, link: linkIssuer } as const satisfies Record<CardRail, CardIssuer>;
export const issuerOf = (card: Pick<CardRecord, "rail">): CardIssuer => ISSUERS[railOf(card)];
