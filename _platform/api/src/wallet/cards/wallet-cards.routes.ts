import type { WalletCardIssued } from "@intentic/api-contract/ingress";
import type { PrismaClient } from "@intentic/prisma";
import { merchantHostOf } from "@intentic/sandbox-contract/protocol/cards/card-purchase";
import { sha256Hex } from "@intentic/sandbox-contract/tunnel-ids";
import { parseJsonWith } from "@intentic/base/json";
import { type Context, Hono } from "hono";
import type { Logger } from "pino";
import { z } from "zod";
import type { Config } from "../../config.js";
import { ingressServer } from "../../ingress.js";
import { verifyStripeSignature } from "../../sandbox/hosted/plan/hosted-plan-stripe.js";
import { ISSUERS } from "./card-issuers.js";
import { cancelCard, CardRefused, cardsOf, catchUpCard, isRepeatOf, issueCard, type OpenRequest, openCard, revealCard, type Served } from "./card-lifecycle.js";
import { CARDS_OFF, type CardKit, cardsEnabled, issuingAvailable, RailError, railAvailable, railsOf } from "./card-rails.js";
import { type CardRecord, cardRowOf, cardSelect, isOpen } from "./card-store.js";
import { STRIPE_VERSION } from "./card-stripe.js";
import { AuthorizationSchema, decideAuthorization, onAuthorizationRecorded, onTransactionCreated, TransactionSchema } from "./card-webhook.js";

/* CARDS FOR ONE PURCHASE EACH, THE SANDBOX'S DOOR (2026-12-21; api-contract ingress/wallet-card-schemas.ts). Under the
 * connect token, like the signer's routes (wallet.routes.ts), and like them re-checking everything here: the purchase is
 * bound to the owner's approval of exactly this rail, merchant host, amount and currency, the approval is spent with the
 * row's writing, and a card's details go only to the sandbox that asked, only while the card is live. Plus Stripe's
 * webhook for Issuing (card-webhook.ts). All of it 404s while the platform offers no card rail. */

type Admitted = { readonly ok: true; readonly ownerId: string; readonly sandboxId: string } | { readonly ok: false; readonly reason: string };

export interface WalletCardDeps {
    readonly config: Config;
    readonly prisma: PrismaClient;
    // Every call to Stripe and Link goes through it; the suites hand in-process stand-ins of both.
    readonly fetch?: typeof fetch;
    readonly now?: () => Date;
}

type Env = { Variables: { logger: Logger } };

// Who is asking, or 404 for a platform with no card rail and for an unknown token alike.
const admit = async (config: Config, prisma: PrismaClient, token: string | undefined): Promise<Admitted> => {
    if (!cardsEnabled(config)) {
        return { ok: false, reason: CARDS_OFF };
    }
    const sandbox = token === undefined ? null : await prisma.sandbox.findUnique({ where: { tokenDigest: sha256Hex(token) }, select: { id: true, ownerId: true } });
    return sandbox === null ? { ok: false, reason: `unknown sandbox` } : { ok: true, ownerId: sandbox.ownerId, sandboxId: sandbox.id };
};

const issuedOf = (served: Served): WalletCardIssued =>
    served.credentials === undefined ? { card: cardRowOf(served.card) } : { card: cardRowOf(served.card), credentials: served.credentials };

// A card made earlier for the same purchase, answered again: caught up with its rail, with its details when it is live
// and this is the sandbox that asked.
const answerAgain = async (kit: CardKit, card: CardRecord, sandboxId: string): Promise<Served> => {
    const caught = await catchUpCard(kit, card, true);
    return caught.status === `live` && caught.sandboxId === sandboxId ? revealCard(kit, caught) : { card: caught };
};

// Why no card is made for this purchase here: a merchant not reached over https by name, a rail not offered, or (Issuing)
// another currency than its cards are made in. Otherwise the merchant's host the approval binds to.
const purchaseRefusal = (config: Config, body: OpenRequest["body"]): { readonly status: 400 | 404; readonly message: string } | { readonly merchantHost: string } => {
    const merchant = merchantHostOf(body.merchantUrl);
    if (`refusal` in merchant) {
        return { status: 400, message: merchant.refusal };
    }
    if (!railAvailable(config, body.rail)) {
        return { status: 404, message: `the ${body.rail} card rail is not offered on this platform` };
    }
    const currency = config.walletCards.currency.toUpperCase();
    if (body.rail === `issuing` && body.currency.toUpperCase() !== currency) {
        return {
            status: 400,
            message: `Issuing cards on this platform are made in ${currency} only, and this purchase is in ${body.currency.toUpperCase()}: name its price in ${currency}, or use the Link wallet`,
        };
    }
    return { merchantHost: merchant.host };
};

/* One card purchase: the same purchase asked again (an answer lost on the way) is answered its card before anything
 * else; a new one needs its rail set up, spends its approval with its row, and is made at the rail. */
const issue = async (kit: CardKit, request: OpenRequest): Promise<Served> => {
    const held = await kit.prisma.walletCard.findUnique({
        where: { userId_purchaseId: { userId: request.userId, purchaseId: request.body.purchaseId } },
        select: cardSelect,
    });
    if (held !== null) {
        return answerAgain(kit, isRepeatOf(held, request), request.sandboxId);
    }
    const notReady = await ISSUERS[request.body.rail].notReady(kit, request.userId);
    if (notReady !== undefined) {
        throw new CardRefused(409, notReady);
    }
    const opened = await openCard(kit, request);
    return opened.repeated ? answerAgain(kit, opened.card, request.sandboxId) : issueCard(kit, opened.card, request.body.why);
};

const EventSchema = z.object({ type: z.string(), data: z.object({ object: z.unknown() }) });
type CardEvent = z.infer<typeof EventSchema>;
type EventObject = CardEvent["data"]["object"];

// Stripe's yes or no to one real-time authorization; anything that fails here is a no.
const decided = async (kit: CardKit, object: EventObject): Promise<boolean> => {
    const authorization = AuthorizationSchema.safeParse(object);
    if (!authorization.success) {
        return false;
    }
    try {
        const decision = await decideAuthorization(kit, authorization.data);
        kit.logger.info({ authorization: authorization.data.id, card: authorization.data.card, approved: decision.approved, why: decision.why }, `wallet card: authorization decided`);
        return decision.approved;
    } catch (error) {
        kit.logger.error({ err: error, authorization: authorization.data.id }, `wallet card: an authorization could not be decided; declined`);
        return false;
    }
};

// What happened on a card after the fact: an authorization approved, a transaction. Other events are acknowledged.
const recorded = async (kit: CardKit, event: CardEvent): Promise<void> => {
    if (event.type === `issuing_authorization.created` || event.type === `issuing_authorization.updated`) {
        const authorization = AuthorizationSchema.safeParse(event.data.object);
        if (authorization.success) {
            await onAuthorizationRecorded(kit, authorization.data);
        }
    } else if (event.type === `issuing_transaction.created`) {
        const transaction = TransactionSchema.safeParse(event.data.object);
        if (transaction.success) {
            await onTransactionCreated(kit, transaction.data);
        }
    }
};

// The caller's card by id: 404 for none of the account's, 403 for one another of its sandboxes asked for.
const callerCard = async (
    prisma: PrismaClient,
    caller: { readonly ownerId: string; readonly sandboxId: string },
    ask: { readonly cardId: string; readonly onlyTheAsker: string },
): Promise<{ readonly card: CardRecord } | { readonly status: 403 | 404; readonly message: string }> => {
    const card = await prisma.walletCard.findFirst({ where: { id: ask.cardId, userId: caller.ownerId }, select: cardSelect });
    if (card === null) {
        return { status: 404, message: `no card ${ask.cardId} of this account` };
    }
    return card.sandboxId === caller.sandboxId ? { card } : { status: 403, message: `only the sandbox that asked for this card ${ask.onlyTheAsker}` };
};

/* Stripe's Issuing webhook, signed with WALLET_CARDS_STRIPE_WEBHOOK_SECRET. A real-time authorization is answered yes or
 * no in this response (a failure here declines); every other event is acknowledged once handled. */
const cardWebhook = (app: Hono<Env>, deps: { readonly config: Config; readonly kitOf: (c: Context<Env>) => CardKit; readonly now: () => Date }): void => {
    const { config, kitOf, now } = deps;
    app.post(`/cards/webhook`, async (c) => {
        if (!issuingAvailable(config)) {
            return c.json({ error: `Issuing cards are not offered on this platform` }, 404);
        }
        const payload = await c.req.text();
        if (!verifyStripeSignature(payload, c.req.header(`stripe-signature`), config.walletCards.stripeWebhookSecret, now)) {
            return c.json({ error: `bad signature` }, 400);
        }
        const event = parseJsonWith(payload, EventSchema);
        if (event === undefined) {
            return c.json({ error: `malformed event` }, 400);
        }
        const cardKit = kitOf(c);
        if (event.type === `issuing_authorization.request`) {
            return c.json({ approved: await decided(cardKit, event.data.object) }, 200, { "Stripe-Version": STRIPE_VERSION });
        }
        await recorded(cardKit, event);
        return c.json({ received: true });
    });
};

export const walletCardHttpRoutes = ({ config, prisma, fetch: fetchFn = globalThis.fetch, now = () => new Date() }: WalletCardDeps) => {
    const app = new Hono<Env>();
    const ingress = ingressServer(app, `/wallet`);
    const kitOf = (c: Context<Env>): CardKit => ({ config, prisma, fetch: fetchFn, logger: c.get(`logger`), now: now() });

    ingress(`walletCards`, async (c, kit) => {
        const caller = await admit(config, prisma, kit.connectToken);
        if (!caller.ok) {
            return kit.refuse(404, caller.reason);
        }
        const parsed = await kit.body();
        if (parsed === undefined) {
            return kit.refuse(400, `the cards body must be {"ids"?: [card or purchase ids], "limit"?}`);
        }
        const cardKit = kitOf(c);
        const cards = await cardsOf(cardKit, caller.ownerId, parsed);
        return kit.answer({ rails: await railsOf(cardKit, caller.ownerId), cards: cards.map(cardRowOf) });
    });

    ingress(`walletCardIssue`, async (c, kit) => {
        const caller = await admit(config, prisma, kit.connectToken);
        if (!caller.ok) {
            return kit.refuse(404, caller.reason);
        }
        const body = await kit.body();
        if (body === undefined) {
            return kit.refuse(400, `the issue body must carry an approvalId, a purchaseId (8 to 64 characters), a rail, the merchant's URL, an amount in minor units and a currency`);
        }
        const checked = purchaseRefusal(config, body);
        if (!(`merchantHost` in checked)) {
            return kit.refuse(checked.status, checked.message);
        }
        try {
            return kit.answer(issuedOf(await issue(kitOf(c), { userId: caller.ownerId, sandboxId: caller.sandboxId, body, merchantHost: checked.merchantHost })));
        } catch (error) {
            if (error instanceof CardRefused) {
                return kit.refuse(error.status, error.message);
            }
            c.get(`logger`).error({ err: error, purchaseId: body.purchaseId }, `wallet card issue failed`);
            return kit.refuse(503, `the card could not be made: the platform failed before any card existed; ask again with the same purchaseId`);
        }
    });

    ingress(`walletCardCredentials`, async (c, kit) => {
        const caller = await admit(config, prisma, kit.connectToken);
        if (!caller.ok) {
            return kit.refuse(404, caller.reason);
        }
        const body = await kit.body();
        if (body === undefined) {
            return kit.refuse(400, `the credentials body must be {"cardId"}`);
        }
        const own = await callerCard(prisma, caller, { cardId: body.cardId, onlyTheAsker: `is served its details` });
        if (!(`card` in own)) {
            return kit.refuse(own.status, own.message);
        }
        const cardKit = kitOf(c);
        const caught = await catchUpCard(cardKit, own.card, false);
        if (!isOpen(caught)) {
            return kit.refuse(409, `the card is ${caught.status}: its details are no longer served`);
        }
        const served = await revealCard(cardKit, caught);
        if (!isOpen(served.card)) {
            return kit.refuse(409, `the card is ${served.card.status}${served.card.reason === null ? `` : ` (${served.card.reason})`}: its details are not served`);
        }
        if (served.card.status === `live` && served.credentials === undefined) {
            return kit.refuse(502, `the card's details could not be read from its rail; ask again`);
        }
        return kit.answer(issuedOf(served));
    });

    ingress(`walletCardCancel`, async (c, kit) => {
        const caller = await admit(config, prisma, kit.connectToken);
        if (!caller.ok) {
            return kit.refuse(404, caller.reason);
        }
        const body = await kit.body();
        if (body === undefined) {
            return kit.refuse(400, `the cancel body must be {"cardId"}`);
        }
        const own = await callerCard(prisma, caller, { cardId: body.cardId, onlyTheAsker: `gives it up` });
        if (!(`card` in own)) {
            return kit.refuse(own.status, own.message);
        }
        try {
            return kit.answer(cardRowOf(await cancelCard(kitOf(c), own.card, `given up unused by the sandbox`)));
        } catch (error) {
            if (error instanceof RailError) {
                c.get(`logger`).warn({ err: error, cardId: own.card.id }, `wallet card cancel failed at the rail`);
                return kit.refuse(502, `the card could not be cancelled at its rail: ${error.message}; it still ends with its life`);
            }
            throw error;
        }
    });

    cardWebhook(app, { config, kitOf, now });
    return app;
};
