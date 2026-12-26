import { WalletCardIssuedSchema, WalletCardRowSchema, WalletCardsSchema } from "@intentic/api-contract/ingress";
import { Prisma } from "@intentic/prisma";
import { Hono } from "hono";
import type { Logger } from "pino";
import { z } from "zod";
import type { Config } from "../../config.js";
import { encryptSecret } from "../../crypto.js";
import { sweepWalletCards } from "./card-lifecycle.js";
import { walletCardHttpRoutes } from "./wallet-cards.routes.js";
import { cardApproval, cardConfig, fakeLink, fakeStripe, linkedAccount, railsFetch, storedAccount, storedCard, stripeSignature } from "./wallet-cards.testing.js";
import { NOW, seededWallet, silentLogger, walletRows, type WalletSeed } from "../wallet.testing.js";

/* THE SANDBOX'S DOOR TO CARDS (2026-12-21). A card is the one thing on the wallet a compromised sandbox could spend at
 * any merchant, so the platform is the fence: a card only against the owner's approval of exactly this rail, merchant,
 * amount and currency, spent once; its number only to the sandbox that asked, only while live, never written down; and
 * Stripe told yes only for the one purchase the card was made for. */

const config = cardConfig();

const rig = (seed: WalletSeed = {}, over: { config?: Config } = {}) => {
    const store = walletRows({ accounts: [storedAccount()], ...seed });
    const stripe = fakeStripe();
    const link = fakeLink();
    const clock = { now: NOW };
    const host = new Hono<{ Variables: { logger: Logger } }>();
    host.use(`*`, async (c, next) => {
        c.set(`logger`, silentLogger);
        await next();
    });
    host.route(`/wallet`, walletCardHttpRoutes({ config: over.config ?? config, prisma: store.prisma, fetch: railsFetch(stripe, link), now: () => clock.now }));
    const post = (path: string, body: unknown, token = `tok`) =>
        host.request(path, { method: `POST`, headers: { "content-type": `application/json`, "x-intentic-connect": token }, body: JSON.stringify(body) });
    const webhook = (event: unknown, signature?: string) => {
        const payload = JSON.stringify(event);
        return host.request(`/wallet/cards/webhook`, {
            method: `POST`,
            headers: { "content-type": `application/json`, "stripe-signature": signature ?? stripeSignature(payload, clock.now) },
            body: payload,
        });
    };
    return { ...store, stripe, link, clock, post, webhook };
};

const errorOf = async (response: Response): Promise<string> => z.object({ error: z.string() }).parse(await response.json()).error;
const issuedOf = async (response: Response) => WalletCardIssuedSchema.parse(await response.json());

const issueBody = (over: Record<string, unknown> = {}) => ({
    approvalId: `approval-card`,
    purchaseId: `purchase-0001`,
    rail: `issuing`,
    merchantUrl: `https://shop.example.com/checkout?cart=7`,
    amountMinor: 2340,
    currency: `USD`,
    why: `Buying the 2-pack of filters the owner asked for.`,
    conversationId: `conv-1`,
    ...over,
});

describe(`the card feature switch`, () => {
    it(`answers 404 everywhere while no card rail is configured, and Issuing stays off until the operator attests PCI`, async () => {
        const off = rig({}, { config: cardConfig({ issuing: false, link: false }) });
        expect((await off.post(`/wallet/cards`, {})).status).toBe(404);
        expect((await off.post(`/wallet/card/issue`, issueBody())).status).toBe(404);
        expect((await off.post(`/wallet/card/credentials`, { cardId: `card-1` })).status).toBe(404);
        expect((await off.webhook({ type: `ping`, data: { object: {} } })).status).toBe(404);
        const unattested = rig({}, { config: cardConfig({ attested: false, link: false }) });
        expect((await unattested.post(`/wallet/cards`, {})).status).toBe(404);
        const linkOnly = rig({ approvals: [cardApproval()] }, { config: cardConfig({ attested: false }) });
        const rails = WalletCardsSchema.parse(await (await linkOnly.post(`/wallet/cards`, {})).json()).rails;
        expect(rails.issuing).toEqual({ available: false, ready: false });
        expect(rails.link).toEqual({ available: true, ready: false });
        const refused = await linkOnly.post(`/wallet/card/issue`, issueBody());
        expect(refused.status).toBe(404);
        expect(await errorOf(refused)).toContain(`issuing card rail is not offered`);
    });

    it(`refuses an unknown connect token like a disabled feature`, async () => {
        const { post } = rig();
        for (const path of [`/wallet/cards`, `/wallet/card/issue`, `/wallet/card/credentials`, `/wallet/card/cancel`]) {
            expect((await post(path, {}, `nope`)).status).toBe(404);
        }
    });
});

describe(`a card on Stripe Issuing`, () => {
    it(`makes a single-use virtual card limited to the amount plus the buffer, keyed by its row, and answers its details without writing them`, async () => {
        const { post, stripe, cards, approvals } = rig({ approvals: [cardApproval()] });
        const response = await post(`/wallet/card/issue`, issueBody());
        expect(response.status).toBe(200);
        const issued = await issuedOf(response);
        expect(issued.credentials).toEqual({ number: `4000002500004242`, cvc: `123`, expMonth: 12, expYear: 2030, name: `Ada Lovelace` });
        expect(issued.card).toMatchObject({
            status: `live`,
            rail: `issuing`,
            purchaseId: `purchase-0001`,
            merchantHost: `shop.example.com`,
            amountMinor: 2340,
            // 2340 + ceil(2% of 2340) = 2340 + 47.
            limitMinor: 2387,
            currency: `usd`,
            last4: `4242`,
            approved: `session`,
            sandboxId: `sbx-1`,
            conversationId: `conv-1`,
            expiresAt: new Date(NOW.getTime() + 15 * 60_000).toISOString(),
        });
        const [create, read] = stripe.requests;
        expect(create?.method).toBe(`POST`);
        expect(create?.path).toBe(`/v1/issuing/cards`);
        expect(create?.headers.get(`idempotency-key`)).toBe(issued.card.id);
        expect(create?.headers.get(`authorization`)).toBe(`Bearer sk_test_cards`);
        expect(Object.fromEntries(create?.form ?? [])).toEqual({
            cardholder: `ich_1`,
            currency: `usd`,
            type: `virtual`,
            status: `active`,
            "spending_controls[spending_limits][0][amount]": `2387`,
            "spending_controls[spending_limits][0][interval]": `all_time`,
            "lifecycle_controls[cancel_after][payment_count]": `1`,
            "metadata[intentic_card]": issued.card.id,
        });
        expect(read?.path).toBe(`/v1/issuing/cards/ic_1?expand[]=number&expand[]=cvc`);
        // The approval is spent with the row's writing, and the row holds no number or CVC.
        expect(approvals[0]?.spentAt).toEqual(NOW);
        expect(cards[0]).toMatchObject({ approvalId: `approval-card`, providerId: `ic_1`, status: `live` });
        expect(JSON.stringify(cards)).not.toContain(`4000002500004242`);
        expect(Object.keys(cards[0] ?? {}).filter((column) => /number|cvc/i.test(column))).toEqual([]);
    });

    it(`answers the same card for the same purchaseId, made once, and refuses that id for another purchase`, async () => {
        const { post, stripe } = rig({ approvals: [cardApproval()] });
        const first = await issuedOf(await post(`/wallet/card/issue`, issueBody()));
        const again = await issuedOf(await post(`/wallet/card/issue`, issueBody()));
        expect(again.card.id).toBe(first.card.id);
        expect(again.credentials?.number).toBe(`4000002500004242`);
        expect(stripe.requests.filter((request) => request.method === `POST` && request.path === `/v1/issuing/cards`)).toHaveLength(1);
        const other = await post(`/wallet/card/issue`, issueBody({ amountMinor: 999 }));
        expect(other.status).toBe(409);
        // Another sandbox naming the same purchase is not its retry.
        expect((await post(`/wallet/card/issue`, issueBody(), `tok-2`)).status).toBe(409);
    });

    it(`writes the card again when Postgres aborted its transaction for a concurrent one, and answers 503 only after three`, async () => {
        const { post, db, cards } = rig({ approvals: [cardApproval()] });
        const conflict = () => new Prisma.PrismaClientKnownRequestError(`could not serialize access`, { code: `P2034`, clientVersion: `test` });
        db.$transaction.mockImplementationOnce(async () => { throw conflict(); });
        expect((await post(`/wallet/card/issue`, issueBody())).status).toBe(200);
        expect(cards).toHaveLength(1);

        for (let attempt = 0; attempt < 3; attempt += 1) {
            db.$transaction.mockImplementationOnce(async () => { throw conflict(); });
        }
        const busy = await post(`/wallet/card/issue`, issueBody({ purchaseId: `purchase-0002` }));
        expect(busy.status).toBe(503);
        expect(cards).toHaveLength(1);
    });

    it(`refuses a purchase in another currency than the Issuing account's, saying which`, async () => {
        const { post, stripe } = rig({ approvals: [cardApproval({}, { currency: `eur` })] });
        const response = await post(`/wallet/card/issue`, issueBody({ currency: `eur` }));
        expect(response.status).toBe(400);
        expect(await errorOf(response)).toContain(`made in USD only, and this purchase is in EUR`);
        expect(stripe.requests).toHaveLength(0);
    });

    it(`refuses a merchant over plain http and one named by address`, async () => {
        const { post } = rig({ approvals: [cardApproval()] });
        expect((await post(`/wallet/card/issue`, issueBody({ merchantUrl: `http://shop.example.com/` }))).status).toBe(400);
        expect((await post(`/wallet/card/issue`, issueBody({ merchantUrl: `https://10.0.0.1/` }))).status).toBe(400);
    });

    it(`answers 428 approval_required for no approval, one for another amount or host, one spent or lapsed, or one of another sandbox`, async () => {
        const cases: { approval: ReturnType<typeof cardApproval> | undefined; says: string }[] = [
            { approval: undefined, says: `no such approval` },
            { approval: cardApproval({}, { amountMinor: 2000 }), says: `another rail, merchant, amount or currency` },
            { approval: cardApproval({}, { merchantHost: `evil.example.com` }), says: `another rail, merchant, amount or currency` },
            { approval: cardApproval({}, { rail: `link` }), says: `another rail, merchant, amount or currency` },
            { approval: cardApproval({ spentAt: NOW }), says: `already spent` },
            { approval: cardApproval({ expiresAt: NOW }), says: `expired` },
            { approval: cardApproval({ sandboxId: `sbx-2` }), says: `another sandbox` },
        ];
        for (const { approval, says } of cases) {
            const { post, stripe, cards } = rig({ approvals: approval === undefined ? [] : [approval] });
            const response = await post(`/wallet/card/issue`, issueBody());
            expect(response.status).toBe(428);
            const error = await errorOf(response);
            expect(error).toStartWith(`approval_required: `);
            expect(error).toContain(says);
            expect(cards).toHaveLength(0);
            expect(stripe.requests).toHaveLength(0);
        }
    });

    it(`asks for a passkey approval when any of the owner's wallets asks for one`, async () => {
        const session = rig({ approvals: [cardApproval()], wallets: [seededWallet({ requirePasskey: true })] });
        const refused = await session.post(`/wallet/card/issue`, issueBody());
        expect(refused.status).toBe(428);
        expect(await errorOf(refused)).toContain(`passkey`);
        const passkey = rig({ approvals: [cardApproval({ method: `passkey`, credentialId: `cred-1` })], wallets: [seededWallet({ requirePasskey: true })] });
        const made = await issuedOf(await passkey.post(`/wallet/card/issue`, issueBody()));
        expect(made.card).toMatchObject({ status: `live`, approved: `passkey` });
    });

    it(`refuses with 409 while no cardholder is set up, spending nothing`, async () => {
        const { post, approvals } = rig({ approvals: [cardApproval()], accounts: [] });
        const response = await post(`/wallet/card/issue`, issueBody());
        expect(response.status).toBe(409);
        expect(await errorOf(response)).toContain(`no cardholder`);
        expect(approvals[0]?.spentAt).toBeNull();
    });

    it(`fails the card and gives the approval back when Stripe refuses`, async () => {
        const { post, stripe, cards, approvals } = rig({ approvals: [cardApproval()] });
        stripe.knobs.refuseCreate = `Your Issuing balance is insufficient.`;
        const issued = await issuedOf(await post(`/wallet/card/issue`, issueBody()));
        expect(issued.card.status).toBe(`failed`);
        expect(issued.card.reason).toContain(`Issuing balance is insufficient`);
        expect(issued.credentials).toBeUndefined();
        expect(approvals[0]?.spentAt).toBeNull();
        expect(cards[0]?.approvalId).toBeNull();
        // The yes still stands for the purchase asked anew.
        stripe.knobs.refuseCreate = undefined;
        const retried = await issuedOf(await post(`/wallet/card/issue`, issueBody({ purchaseId: `purchase-0002` })));
        expect(retried.card.status).toBe(`live`);
    });

    it(`leaves a card whose create answer was lost pending, and reconciles it under the same key when read by purchaseId`, async () => {
        const { post, stripe, cards } = rig({ approvals: [cardApproval()] });
        stripe.knobs.lose = `POST /v1/issuing/cards`;
        const lost = await issuedOf(await post(`/wallet/card/issue`, issueBody()));
        expect(lost.card.status).toBe(`pending`);
        expect(lost.card.reason).toContain(`answer was lost`);
        expect(stripe.cards.size).toBe(1);
        const read = WalletCardsSchema.parse(await (await post(`/wallet/cards`, { ids: [`purchase-0001`] })).json());
        expect(read.cards.map((card) => [card.purchaseId, card.status])).toEqual([[`purchase-0001`, `live`]]);
        const creates = stripe.requests.filter((request) => request.method === `POST` && request.path === `/v1/issuing/cards`);
        expect(creates.map((request) => request.headers.get(`idempotency-key`))).toEqual([lost.card.id, lost.card.id]);
        expect(stripe.cards.size).toBe(1);
        expect(cards[0]?.providerId).toBe(`ic_1`);
    });
});

describe(`a card's details`, () => {
    it(`are served to the sandbox that asked, read from Stripe each time, and to no other`, async () => {
        const { post, stripe } = rig({ cards: [storedCard()] });
        stripe.seedCard();
        const served = await issuedOf(await post(`/wallet/card/credentials`, { cardId: `card-1` }));
        expect(served.credentials?.number).toBe(`4000002500004242`);
        const other = await post(`/wallet/card/credentials`, { cardId: `card-1` }, `tok-2`);
        expect(other.status).toBe(403);
        expect((await post(`/wallet/card/credentials`, { cardId: `card-elsewhere` })).status).toBe(404);
    });

    it(`are refused once the card is used, and once its life ran out, which expires and cancels it`, async () => {
        const used = rig({ cards: [storedCard({ status: `used` })] });
        const refused = await used.post(`/wallet/card/credentials`, { cardId: `card-1` });
        expect(refused.status).toBe(409);
        expect(await errorOf(refused)).toContain(`used`);
        const lapsed = rig({ cards: [storedCard({ expiresAt: new Date(NOW.getTime() - 1) })] });
        lapsed.stripe.seedCard();
        expect((await lapsed.post(`/wallet/card/credentials`, { cardId: `card-1` })).status).toBe(409);
        expect(lapsed.cards[0]).toMatchObject({ status: `expired`, railCanceledAt: NOW });
        expect(lapsed.stripe.cards.get(`ic_1`)?.status).toBe(`canceled`);
    });

    it(`are given up by the sandbox that asked: cancelled at Stripe and marked`, async () => {
        const { post, stripe, cards } = rig({ cards: [storedCard()] });
        stripe.seedCard();
        expect((await post(`/wallet/card/cancel`, { cardId: `card-1` }, `tok-2`)).status).toBe(403);
        const row = WalletCardRowSchema.parse(await (await post(`/wallet/card/cancel`, { cardId: `card-1` })).json());
        expect(row).toMatchObject({ status: `canceled`, reason: `given up unused by the sandbox` });
        expect(stripe.cards.get(`ic_1`)?.status).toBe(`canceled`);
        expect(cards[0]?.railCanceledAt).toEqual(NOW);
    });
});

describe(`Issuing's webhook`, () => {
    const authorizationRequest = (amount: number, over: Record<string, unknown> = {}) => ({
        type: `issuing_authorization.request`,
        data: {
            object: {
                id: `iauth_1`,
                object: `issuing.authorization`,
                approved: false,
                amount: 0,
                card: { id: `ic_1`, object: `issuing.card` },
                merchant_data: { name: `SHOP EXAMPLE` },
                pending_request: { amount, currency: `usd`, is_amount_controllable: false },
                ...over,
            },
        },
    });
    const approvedOf = async (response: Response): Promise<boolean> => z.object({ approved: z.boolean() }).parse(await response.json()).approved;

    it(`refuses a bad signature with 400 and touches nothing`, async () => {
        const { webhook, cards } = rig({ cards: [storedCard()] });
        const response = await webhook(authorizationRequest(2340), `t=${Math.floor(NOW.getTime() / 1000)},v1=${`0`.repeat(64)}`);
        expect(response.status).toBe(400);
        expect(cards[0]?.status).toBe(`live`);
    });

    it(`approves the purchase within the card's limit, in its currency, and answers under Stripe-Version`, async () => {
        const { webhook, cards } = rig({ cards: [storedCard()] });
        const response = await webhook(authorizationRequest(2387));
        expect(response.status).toBe(200);
        expect(response.headers.get(`stripe-version`)).toBe(`2025-03-31.basil`);
        expect(await approvedOf(response)).toBe(true);
        expect(cards[0]).toMatchObject({ status: `used`, usedAt: NOW, authorizedMinor: 2387, merchantName: `SHOP EXAMPLE` });
    });

    it.each<readonly [string, Parameters<typeof storedCard>[0], number, Record<string, unknown>?]>([
        [`over the limit`, {}, 2388],
        [`in another currency`, {}, 2340, { pending_request: { amount: 2340, currency: `eur` } }],
        [`after its life`, { expiresAt: NOW }, 2340],
        [`on a card it does not know`, {}, 2340, { card: { id: `ic_unknown` } }],
        [`on a Link card`, { rail: `link` }, 2340],
    ])(`declines %s, and leaves the card unused`, async (_label, card, amount, over) => {
        const { webhook, cards } = rig({ cards: [storedCard(card)] });
        expect(await approvedOf(await webhook(authorizationRequest(amount, over)))).toBe(false);
        expect(cards[0]?.status).toBe(`live`);
    });

    it(`says yes to one of two purchases racing for the card, and to none after`, async () => {
        const { webhook } = rig({ cards: [storedCard()] });
        const raced = await Promise.all([webhook(authorizationRequest(2340)), webhook(authorizationRequest(2340))]);
        expect((await Promise.all(raced.map(approvedOf))).toSorted()).toEqual([false, true]);
        expect(await approvedOf(await webhook(authorizationRequest(40)))).toBe(false);
    });

    it(`lets one card check through without spending the card, and not a second`, async () => {
        const { webhook, cards } = rig({ cards: [storedCard()] });
        expect(await approvedOf(await webhook(authorizationRequest(0)))).toBe(true);
        expect(cards[0]).toMatchObject({ status: `live`, verificationAuths: 1, usedAt: null });
        expect(await approvedOf(await webhook(authorizationRequest(100)))).toBe(false);
        expect(await approvedOf(await webhook(authorizationRequest(2340)))).toBe(true);
    });

    it(`marks the card used on its transactions, counts each once however often Stripe sends it, and cancels it at Stripe once`, async () => {
        const { webhook, stripe, cards } = rig({ cards: [storedCard()] });
        stripe.seedCard();
        const transactionOf = (id: string, type: string, amount: number) => ({
            type: `issuing_transaction.created`,
            data: { object: { id, object: `issuing.transaction`, type, amount, currency: `usd`, card: `ic_1`, merchant_data: { name: `SHOP EXAMPLE` } } },
        });
        const transaction = transactionOf(`ipi_1`, `capture`, -2340);
        expect((await webhook(transaction)).status).toBe(200);
        expect(cards[0]).toMatchObject({ status: `used`, spentMinor: 2340, merchantName: `SHOP EXAMPLE`, usedAt: NOW, railCanceledAt: NOW });
        expect(stripe.cards.get(`ic_1`)?.status).toBe(`canceled`);
        const refund = transactionOf(`ipi_2`, `refund`, 340);
        await Promise.all([webhook(transaction), webhook(refund), webhook(refund)]);
        expect(cards[0]?.spentMinor).toBe(2000);
        expect(stripe.requests.filter((request) => request.method === `POST` && request.path === `/v1/issuing/cards/ic_1`)).toHaveLength(1);
    });

    it(`marks the card used on an approved authorization Stripe recorded, and cancels it`, async () => {
        const { webhook, stripe, cards } = rig({ cards: [storedCard()] });
        stripe.seedCard();
        const created = { type: `issuing_authorization.created`, data: { object: { id: `iauth_1`, approved: true, amount: 2340, card: { id: `ic_1` }, merchant_data: { name: `SHOP` } } } };
        expect((await webhook(created)).status).toBe(200);
        expect(cards[0]).toMatchObject({ status: `used`, authorizedMinor: 2340, railCanceledAt: NOW });
        expect(stripe.cards.get(`ic_1`)?.status).toBe(`canceled`);
    });
});

describe(`the sweep`, () => {
    it(`expires and cancels a live card past its life, cancels a spent one whose cancel is still owed, and leaves one inside its life`, async () => {
        const { prisma, cards } = walletRows({
            cards: [
                storedCard({ id: `card-old`, expiresAt: new Date(NOW.getTime() - 60_000) }),
                storedCard({ id: `card-new`, providerId: `ic_2` }),
                storedCard({ id: `card-spent`, providerId: `ic_3`, status: `used` }),
            ],
        });
        const stripe = fakeStripe();
        for (const id of [`ic_1`, `ic_2`, `ic_3`]) {
            stripe.seedCard(id);
        }
        const swept = await sweepWalletCards({ config, prisma, fetch: railsFetch(stripe, fakeLink()), logger: silentLogger, now: NOW });
        expect(swept).toEqual({ expired: 1, canceled: 1 });
        expect(cards.map((card) => [card.id, card.status, card.railCanceledAt])).toEqual([
            [`card-old`, `expired`, NOW],
            [`card-new`, `live`, null],
            [`card-spent`, `used`, NOW],
        ]);
        expect([...stripe.cards.values()].map((card) => card.status)).toEqual([`canceled`, `active`, `canceled`]);
    });
});

describe(`a card from the owner's Link wallet`, () => {
    const linked = (over: Parameters<typeof linkedAccount>[0] = {}) => rig({ approvals: [cardApproval({}, { rail: `link` })], accounts: [linkedAccount(over)] });
    const linkBody = (over: Record<string, unknown> = {}) => issueBody({ rail: `link`, ...over });

    it(`asks Link for a spend request on the default card and waits for the owner's yes there, then serves its card`, async () => {
        const { post, link, cards, clock } = linked();
        const pending = await issuedOf(await post(`/wallet/card/issue`, linkBody()));
        expect(pending.card).toMatchObject({ status: `pending`, rail: `link`, approvalUrl: `https://app.link.test/approve/lsrq_1` });
        expect(pending.credentials).toBeUndefined();
        const create = link.requests.find((request) => request.method === `POST` && request.path === `/spend_requests`);
        expect(create?.headers.get(`authorization`)).toBe(`Bearer at-1`);
        expect(create?.body).toMatchObject({
            payment_details: `pd_default`,
            credential_type: `card`,
            amount: 2340,
            currency: `usd`,
            merchant_name: `shop.example.com`,
            merchant_url: `https://shop.example.com/checkout?cart=7`,
            request_approval: true,
            buffer_amount: 47,
            idempotency_key: pending.card.id,
        });
        expect(String(create?.body[`context`]).length).toBeGreaterThanOrEqual(100);
        expect(String(create?.body[`context`])).toContain(`Buying the 2-pack of filters`);
        // Still waiting in Link: no details, the row unchanged.
        const waiting = await issuedOf(await post(`/wallet/card/credentials`, { cardId: pending.card.id }));
        expect(waiting).toMatchObject({ card: { status: `pending` } });
        expect(waiting.credentials).toBeUndefined();
        // The owner says yes in Link.
        link.answers(`approved`);
        clock.now = new Date(NOW.getTime() + 60_000);
        const served = await issuedOf(await post(`/wallet/card/credentials`, { cardId: pending.card.id }));
        expect(served.credentials).toEqual({ number: `5555555555554444`, cvc: `321`, expMonth: 11, expYear: 2031, name: `Ada Lovelace` });
        expect(served.card).toMatchObject({ status: `live`, last4: `4444`, expiresAt: new Date(NOW.getTime() + 16 * 60_000).toISOString() });
        expect(JSON.stringify(cards)).not.toContain(`5555555555554444`);
    });

    it(`fails the card when the owner declines in Link, and expires it when Link's window passes`, async () => {
        const declined = linked();
        const pending = await issuedOf(await declined.post(`/wallet/card/issue`, linkBody()));
        declined.link.answers(`denied`);
        expect((await declined.post(`/wallet/card/credentials`, { cardId: pending.card.id })).status).toBe(409);
        expect(declined.cards[0]).toMatchObject({ status: `failed`, reason: `the owner declined in Link` });
        const lapsed = linked();
        const other = await issuedOf(await lapsed.post(`/wallet/card/issue`, linkBody()));
        lapsed.link.answers(`expired`);
        const read = WalletCardsSchema.parse(await (await lapsed.post(`/wallet/cards`, { ids: [other.card.id] })).json());
        expect(read.cards[0]?.status).toBe(`expired`);
    });

    it(`refuses Link's card when what Link approved is not the purchase, and cancels it there`, async () => {
        const { post, link, cards } = linked();
        const pending = await issuedOf(await post(`/wallet/card/issue`, linkBody()));
        link.answers(`approved`);
        link.knobs.tamperAmount = true;
        expect((await post(`/wallet/card/credentials`, { cardId: pending.card.id })).status).toBe(409);
        expect(cards[0]?.status).toBe(`failed`);
        expect(link.spends.get(`lsrq_1`)?.status).toBe(`canceled`);
    });

    it(`asks again without the buffer where Link refuses buffer_amount, and the card then takes the amount exactly`, async () => {
        const { post, link } = linked();
        link.knobs.refuseBuffer = true;
        const pending = await issuedOf(await post(`/wallet/card/issue`, linkBody()));
        expect(pending.card).toMatchObject({ status: `pending`, limitMinor: 2340 });
        expect(link.spends.get(`lsrq_1`)?.buffer_amount).toBeUndefined();
    });

    it(`refreshes an access token about to lapse first, keeping the rotated refresh token, encrypted`, async () => {
        const { post, link, accounts } = linked({ linkTokenExpiresAt: new Date(NOW.getTime() + 30_000) });
        const pending = await issuedOf(await post(`/wallet/card/issue`, linkBody()));
        expect(pending.card.status).toBe(`pending`);
        const refresh = link.requests.find((request) => request.path === `/device/token`);
        expect(refresh?.body).toMatchObject({ grant_type: `refresh_token`, refresh_token: `rt-1`, client_id: `lwlpk_test` });
        expect(link.refresh.has(`rt-1`)).toBe(false);
        const stored = accounts[0];
        expect(stored?.linkRefreshToken).toStartWith(`enc1:`);
        expect(stored?.linkRefreshToken).not.toContain(`rt-2`);
        expect(stored?.linkTokenExpiresAt).toEqual(new Date(NOW.getTime() + 3_600_000));
        expect(link.requests.filter((request) => request.path === `/spend_requests`).map((request) => request.headers.get(`authorization`))).toEqual([`Bearer at-2`]);
    });

    it(`fails the card and gives the approval back when Link no longer accepts the sign-in`, async () => {
        const { post, approvals, accounts } = linked({ linkTokenExpiresAt: new Date(NOW.getTime() + 30_000), linkRefreshToken: encryptSecret(config, `rt-revoked`) });
        const issued = await issuedOf(await post(`/wallet/card/issue`, linkBody()));
        expect(issued.card).toMatchObject({ status: `failed` });
        expect(issued.card.reason).toContain(`no longer accepts`);
        expect(approvals[0]?.spentAt).toBeNull();
        expect(accounts[0]?.linkAccessToken).toBeNull();
    });

    it(`refuses with 409 while no Link wallet is connected`, async () => {
        const { post } = rig({ approvals: [cardApproval({}, { rail: `link` })], accounts: [] });
        const response = await post(`/wallet/card/issue`, linkBody());
        expect(response.status).toBe(409);
        expect(await errorOf(response)).toContain(`Link wallet is not connected`);
    });
});
