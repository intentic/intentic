import { walletApprovalDigest } from "@intentic/sandbox-contract/protocol/wallet/wallet-approval";
import { call, ORPCError } from "@orpc/server";
import type { Config } from "../../config.js";
import type { OrpcContext } from "../../context.js";
import { decryptSecret, encryptSecret } from "../../crypto.js";
import { releaseWalletCards } from "./card-lifecycle.js";
import { walletRoutes } from "../wallet.orpc.js";
import { cardConfig, cardSubject, fakeCardStore, fakeLink, fakeStripe, railsFetch, storedAccount, storedCard } from "./wallet-cards.testing.js";
import { fakeChain, fakeCustody, NOW, seededWallet, silentLogger, softPasskey, walletConfig } from "../wallet.testing.js";

/* THE OWNER'S SIDE OF CARDS (2026-12-21), over their session: the approval of one card purchase, the cards page, the
 * Issuing cardholder, Link's device sign-in and a card cancelled by hand. Stripe and Link are the in-process stand-ins
 * of wallet-cards.testing.ts. */

const user = { id: `user-1`, email: `owner@example.test`, name: `Owner`, image: null, emailVerified: true };
const config = cardConfig();

const rig = (seed: Parameters<typeof fakeCardStore>[0] = {}) => {
    const store = fakeCardStore(seed);
    const stripe = fakeStripe();
    stripe.seedCardholder(`ich_1`);
    const link = fakeLink();
    const clock = { now: NOW };
    const routes = walletRoutes({ custody: fakeCustody(), chain: fakeChain(), fetch: railsFetch(stripe, link), now: () => clock.now });
    const context = (over: Partial<OrpcContext> = {}): OrpcContext =>
        // SAFETY: the card handlers read prisma, config, user, logger and headers and nothing else of the context.
        ({
            prisma: store.prisma,
            config,
            user,
            logger: silentLogger,
            headers: new Headers({ "cf-connecting-ip": `203.0.113.7`, "user-agent": `Mozilla/5.0 (test)` }),
            ...over,
        }) as never;
    return { ...store, stripe, link, clock, routes, context };
};

const refusal = async (promise: Promise<unknown>): Promise<{ code: string; message: string }> => {
    const error = await promise.then(
        () => undefined,
        (thrown: Error) => thrown,
    );
    expect(error).toBeInstanceOf(ORPCError);
    return { code: error instanceof ORPCError ? error.code : ``, message: error?.message ?? `` };
};

// A Link wallet connected under at-1 / rt-1, as the device sign-in leaves it.
const linked = (over: Parameters<typeof storedAccount>[0] = {}) =>
    storedAccount({
        linkAccessToken: encryptSecret(config, `at-1`),
        linkRefreshToken: encryptSecret(config, `rt-1`),
        linkTokenExpiresAt: new Date(NOW.getTime() + 60 * 60_000),
        linkEmail: `ada@example.test`,
        ...over,
    });

describe(`approving one card purchase`, () => {
    const subject = cardSubject();
    const ask = (r: ReturnType<typeof rig>, over: { subject?: ReturnType<typeof cardSubject>; config?: Config } = {}) =>
        call(r.routes.approve, { sandboxId: `sbx-1`, item: `offer-1`, subject: over.subject ?? subject }, { context: r.context({ config: over.config ?? config }) });

    it(`records a session approval of the rail, merchant, amount and currency, with no USDC wallet and no custody provider`, async () => {
        const r = rig();
        const noCustody = { ...cardConfig(), wallet: walletConfig({ custodyUrl: ``, custodyKey: `` }).wallet };
        const answer = await ask(r, { config: noCustody });
        expect(answer).toEqual({ approvalId: r.approvals[0]?.id ?? `none`, expiresAt: new Date(NOW.getTime() + 10 * 60_000).toISOString(), method: `session` });
        expect(r.approvals[0]).toMatchObject({
            digest: walletApprovalDigest(subject),
            kind: `card`,
            rail: `issuing`,
            host: `shop.example.com`,
            amountMinor: 2340,
            currency: `usd`,
            sandboxId: `sbx-1`,
            item: `offer-1`,
        });
        expect(r.approvals[0]?.network ?? null).toBeNull();
        expect(r.approvals[0]?.amountUsd ?? null).toBeNull();
    });

    it(`asks for a passkey when any of the owner's wallets does, and takes one from a pinned approver`, async () => {
        const passkey = softPasskey();
        const r = rig({
            wallets: [seededWallet(), seededWallet({ network: `eip155:84532`, requirePasskey: true })],
            approvers: [{ userId: `user-1`, credentialId: passkey.credentialId, publicKey: passkey.publicKey, rpId: `app.test`, label: null, createdAt: NOW }],
        });
        expect((await refusal(ask(r))).code).toBe(`FORBIDDEN`);
        expect(r.approvals).toHaveLength(0);

        const cosign = passkey.cosign({ v: 1, sandbox: `sbx-1`, item: `offer-1`, digest: walletApprovalDigest(subject) });
        const answer = await call(r.routes.approve, { sandboxId: `sbx-1`, item: `offer-1`, subject, cosign }, { context: r.context() });
        expect(answer.method).toBe(`passkey`);
        expect(r.approvals[0]).toMatchObject({ kind: `card`, method: `passkey`, credentialId: passkey.credentialId });

        // The co-signature is over this purchase: the same yes for another amount does not verify.
        const other = cardSubject({ amountMinor: 9999 });
        const replayed = call(r.routes.approve, { sandboxId: `sbx-1`, item: `offer-1`, subject: other, cosign }, { context: r.context() });
        expect((await refusal(replayed)).code).toBe(`FORBIDDEN`);
    });

    it(`refuses a rail the platform does not offer, an Issuing purchase in another currency, and what is no merchant's host`, async () => {
        const r = rig();
        expect((await refusal(ask(r, { subject: cardSubject({ rail: `link` }), config: cardConfig({ link: false }) }))).code).toBe(`NOT_FOUND`);
        expect((await refusal(ask(r, { config: cardConfig({ attested: false, link: false }) }))).code).toBe(`NOT_FOUND`);

        const euro = await refusal(ask(r, { subject: cardSubject({ currency: `eur` }) }));
        expect(euro).toMatchObject({ code: `BAD_REQUEST` });
        expect(euro.message).toContain(`USD only`);
        // Link spends in the owner's own wallet's currency; the platform's Issuing currency is not its rule.
        expect((await ask(r, { subject: cardSubject({ rail: `link`, currency: `cad` }) })).method).toBe(`session`);

        expect((await refusal(ask(r, { subject: cardSubject({ merchantHost: `10.0.0.1` }) }))).code).toBe(`BAD_REQUEST`);
        expect((await refusal(ask(r, { subject: cardSubject({ merchantHost: `localhost` }) }))).code).toBe(`BAD_REQUEST`);
        expect(r.approvals).toHaveLength(1);
    });

    it(`refuses a sandbox not the account's own`, async () => {
        const r = rig({ sandboxes: [{ id: `sbx-2`, ownerId: `user-2`, tokenDigest: `x` }] });
        const answer = call(r.routes.approve, { sandboxId: `sbx-2`, item: `offer-1`, subject }, { context: r.context() });
        expect((await refusal(answer)).code).toBe(`NOT_FOUND`);
    });
});

describe(`the cards page`, () => {
    it(`answers the rails, Stripe's view of the cardholder, the Link wallet, the approvers and the latest cards`, async () => {
        const r = rig({
            accounts: [linked()],
            cards: [
                storedCard({ id: `card-old`, purchaseId: `p-old`, status: `used`, createdAt: new Date(NOW.getTime() - 60_000) }),
                storedCard({ id: `card-new`, purchaseId: `p-new`, rail: `link`, providerId: `lsrq_9`, createdAt: NOW }),
            ],
        });
        const holder = r.stripe.cardholders.get(`ich_1`);
        if (holder !== undefined) {
            holder.pastDue = [`individual.card_issuing.user_terms_acceptance.date`];
        }
        const page = await call(r.routes.cards, {}, { context: r.context() });
        expect(page.rails.issuing).toMatchObject({
            available: true,
            currency: `usd`,
            cardholder: { name: `Ada Lovelace`, country: `US`, status: `active`, requirementsDue: [`individual.card_issuing.user_terms_acceptance.date`] },
        });
        expect(page.rails.link).toMatchObject({ available: true, connection: { state: `connected`, email: `ada@example.test` } });
        expect(page.requirePasskey).toBe(false);
        expect(page.cards.map((card) => card.id)).toEqual([`card-new`, `card-old`]);
        // The page reads, it does not reconcile: nothing was asked of Link about the cards listed.
        expect(r.link.requests).toHaveLength(0);
    });

    it(`draws without the cardholder while Stripe does not answer`, async () => {
        const r = rig({ accounts: [storedAccount()] });
        r.stripe.knobs.down = true;
        const page = await call(r.routes.cards, {}, { context: r.context() });
        expect(page.rails.issuing.available).toBe(true);
        expect(page.rails.issuing.cardholder).toBeUndefined();
        expect(page.rails.link.connection).toEqual({ state: `disconnected` });
    });

    it(`answers NOT_FOUND on a platform with no card rail, and UNAUTHORIZED without a session`, async () => {
        const r = rig();
        const off = r.context({ config: cardConfig({ issuing: false, link: false }) });
        expect((await refusal(call(r.routes.cards, {}, { context: off }))).code).toBe(`NOT_FOUND`);
        expect((await refusal(call(r.routes.linkConnect, {}, { context: off }))).code).toBe(`NOT_FOUND`);
        expect((await refusal(call(r.routes.cancelCard, { cardId: `card-seed` }, { context: off }))).code).toBe(`NOT_FOUND`);
        expect((await refusal(call(r.routes.cards, {}, { context: r.context({ user: null }) }))).code).toBe(`UNAUTHORIZED`);
        expect(r.stripe.requests).toHaveLength(0);
    });
});

describe(`the Issuing cardholder`, () => {
    const input = {
        firstName: `Zoë`,
        lastName: `O'Brien-Smith`,
        email: `zoe@example.test`,
        phone: `+15555550100`,
        address: { line1: `1 Main St`, city: `Springfield`, postalCode: `12345`, country: `us` },
        acceptTerms: true as const,
    };

    it(`creates the cardholder with the name Stripe takes, the billing address and the terms accepted from this request`, async () => {
        const r = rig({ accounts: [] });
        const answer = await call(r.routes.setCardholder, input, { context: r.context() });
        expect(answer).toEqual({ name: `Zoe O Brien Smith`, country: `US`, status: `active`, requirementsDue: [] });
        const sent = r.stripe.requests.at(-1);
        expect(sent?.path).toBe(`/v1/issuing/cardholders`);
        expect(Object.fromEntries(sent?.form ?? [])).toEqual({
            type: `individual`,
            name: `Zoe O Brien Smith`,
            email: `zoe@example.test`,
            phone_number: `+15555550100`,
            "billing[address][line1]": `1 Main St`,
            "billing[address][city]": `Springfield`,
            "billing[address][postal_code]": `12345`,
            "billing[address][country]": `US`,
            "individual[first_name]": `Zoë`,
            "individual[last_name]": `O'Brien-Smith`,
            "individual[card_issuing][user_terms_acceptance][date]": String(Math.floor(NOW.getTime() / 1000)),
            "individual[card_issuing][user_terms_acceptance][ip]": `203.0.113.7`,
            "individual[card_issuing][user_terms_acceptance][user_agent]": `Mozilla/5.0 (test)`,
        });
        expect(r.accounts[0]).toMatchObject({ userId: `user-1`, stripeCardholderId: `ich_2` });
    });

    it(`updates the cardholder it holds, without the name or type Stripe takes only on a create`, async () => {
        const r = rig({ accounts: [storedAccount()] });
        await call(r.routes.setCardholder, { ...input, email: `new@example.test` }, { context: r.context() });
        const sent = r.stripe.requests.at(-1);
        expect(sent).toMatchObject({ method: `POST`, path: `/v1/issuing/cardholders/ich_1` });
        expect(sent?.form.get(`email`)).toBe(`new@example.test`);
        expect(sent?.form.has(`name`)).toBe(false);
        expect(sent?.form.has(`type`)).toBe(false);
        expect(r.stripe.cardholders.size).toBe(1);
        expect(r.accounts[0]?.stripeCardholderId).toBe(`ich_1`);
    });

    it(`cuts the name to Stripe's 24 characters and leaves the terms address out when the trusted header is absent`, async () => {
        const r = rig({ accounts: [] });
        await call(
            r.routes.setCardholder,
            { ...input, firstName: `Maximiliana Theodora`, lastName: `Featherstonehaugh` },
            { context: r.context({ headers: new Headers({ "x-forwarded-for": `198.51.100.1` }) }) },
        );
        const form = r.stripe.requests.at(-1)?.form;
        expect(form?.get(`name`)).toBe(`Maximiliana Theodora Fea`);
        expect(form?.has(`individual[card_issuing][user_terms_acceptance][ip]`)).toBe(false);
    });

    it(`refuses a name with no Latin letters, a platform with no Issuing, and answers BAD_GATEWAY while Stripe is out`, async () => {
        const r = rig({ accounts: [] });
        expect((await refusal(call(r.routes.setCardholder, { ...input, firstName: `李`, lastName: `王` }, { context: r.context() }))).code).toBe(`BAD_REQUEST`);
        expect(r.stripe.requests).toHaveLength(0);
        const linkOnly = r.context({ config: cardConfig({ issuing: false }) });
        expect((await refusal(call(r.routes.setCardholder, input, { context: linkOnly }))).code).toBe(`NOT_FOUND`);
        r.stripe.knobs.down = true;
        expect((await refusal(call(r.routes.setCardholder, input, { context: r.context() }))).code).toBe(`BAD_GATEWAY`);
        expect(r.accounts).toHaveLength(0);
    });
});

describe(`Link's device sign-in`, () => {
    const connect = (r: ReturnType<typeof rig>) => call(r.routes.linkConnect, {}, { context: r.context() });
    const poll = (r: ReturnType<typeof rig>) => call(r.routes.linkPoll, {}, { context: r.context() });
    const tokenPolls = (r: ReturnType<typeof rig>) => r.link.requests.filter((request) => request.path === `/device/token`).length;

    it(`starts with Link's page and code, the device code kept encrypted`, async () => {
        const r = rig({ accounts: [] });
        expect(await connect(r)).toEqual({
            state: `pending`,
            verificationUrl: `https://login.link.test/device?code=WXYZ-1234`,
            userCode: `WXYZ-1234`,
            expiresAt: new Date(NOW.getTime() + 600_000).toISOString(),
            intervalSeconds: 5,
        });
        expect(r.link.requests[0]).toMatchObject({ method: `POST`, path: `/device/code`, body: { client_id: `lwlpk_test`, connection_label: `Intentic (app.test)` } });
        const stored = r.accounts[0]?.linkDeviceCode ?? ``;
        expect(stored.startsWith(`enc1:`)).toBe(true);
        expect(stored).not.toContain(`dc-1`);
        expect(decryptSecret(config, stored)).toBe(`dc-1`);
    });

    it(`polls Link at most once an interval, slows down when asked, and connects with the tokens encrypted`, async () => {
        const r = rig({ accounts: [linked()] });
        r.link.knobs.polls = [`authorization_pending`, `slow_down`];
        await connect(r);

        expect((await poll(r)).state).toBe(`pending`);
        expect(tokenPolls(r)).toBe(1);
        // Sooner than the interval: answered here, Link is not asked.
        r.clock.now = new Date(NOW.getTime() + 2_000);
        expect((await poll(r)).state).toBe(`pending`);
        expect(tokenPolls(r)).toBe(1);

        r.clock.now = new Date(NOW.getTime() + 5_000);
        expect(await poll(r)).toMatchObject({ state: `pending`, intervalSeconds: 10 });
        r.clock.now = new Date(NOW.getTime() + 12_000);
        expect((await poll(r)).state).toBe(`pending`);
        expect(tokenPolls(r)).toBe(2);

        r.clock.now = new Date(NOW.getTime() + 15_000);
        expect(await poll(r)).toEqual({ state: `connected`, email: `ada@example.test` });
        const account = r.accounts[0];
        expect(account?.linkAccessToken?.startsWith(`enc1:`)).toBe(true);
        expect(decryptSecret(config, account?.linkAccessToken ?? ``)).toBe(`at-2`);
        expect(decryptSecret(config, account?.linkRefreshToken ?? ``)).toBe(`rt-2`);
        expect(account?.linkTokenExpiresAt).toEqual(new Date(NOW.getTime() + 15_000 + 3600_000));
        expect(account).toMatchObject({ linkDeviceCode: null, linkUserCode: null, linkDeviceExpiresAt: null });
        // The grant it replaced is revoked at Link, not left valid with nobody holding it.
        expect(r.link.knobs.revoked).toEqual([`rt-1`]);
    });

    it(`ends the sign-in when the owner declines in Link, and when it lapses, without asking Link after its expiry`, async () => {
        const r = rig({ accounts: [] });
        r.link.knobs.polls = [`access_denied`];
        await connect(r);
        expect(await poll(r)).toEqual({ state: `denied` });
        expect(r.accounts[0]).toMatchObject({ linkDeviceCode: null, linkAccessToken: null });

        r.link.knobs.polls = [`expired_token`];
        await connect(r);
        expect(await poll(r)).toEqual({ state: `expired` });

        await connect(r);
        const asked = tokenPolls(r);
        r.clock.now = new Date(NOW.getTime() + 600_000);
        expect(await poll(r)).toEqual({ state: `expired` });
        expect(tokenPolls(r)).toBe(asked);
        expect(await poll(r)).toEqual({ state: `disconnected` });
    });

    it(`answers NOT_FOUND where the platform offers no Link wallet`, async () => {
        const r = rig();
        const issuingOnly = r.context({ config: cardConfig({ link: false }) });
        expect((await refusal(call(r.routes.linkConnect, {}, { context: issuingOnly }))).code).toBe(`NOT_FOUND`);
        expect((await refusal(call(r.routes.linkPoll, {}, { context: issuingOnly }))).code).toBe(`NOT_FOUND`);
        expect(r.link.requests).toHaveLength(0);
    });

    it(`disconnects: cancels the open Link cards while the sign-in works, revokes the grant and forgets it`, async () => {
        const r = rig({ accounts: [linked()], cards: [storedCard({ id: `card-l`, rail: `link`, providerId: `lsrq_1`, purchaseId: `p-l`, status: `live` })] });
        r.link.spends.set(`lsrq_1`, {
            id: `lsrq_1`,
            status: `approved`,
            amount: 2340,
            currency: `usd`,
            merchant_url: `https://shop.example.com`,
            merchant_name: `Shop`,
            credential_type: `card`,
            approval_url: `https://app.link.test/approve/lsrq_1`,
            context: ``,
            buffer_amount: undefined,
            idempotency_key: `card-l`,
        });
        expect(await call(r.routes.linkDisconnect, {}, { context: r.context() })).toEqual({ state: `disconnected` });
        expect(r.link.spends.get(`lsrq_1`)?.status).toBe(`canceled`);
        expect(r.cards[0]?.status).toBe(`canceled`);
        expect(r.link.knobs.revoked).toEqual([`rt-1`]);
        expect(r.accounts[0]).toMatchObject({ linkAccessToken: null, linkRefreshToken: null, linkEmail: null, stripeCardholderId: `ich_1` });
    });
});

describe(`cancelling a card by hand`, () => {
    it(`cancels the owner's live Issuing card at Stripe, and finds no card of another account`, async () => {
        const r = rig({ cards: [storedCard({ providerId: `ic_1` }), storedCard({ id: `card-theirs`, userId: `user-2`, purchaseId: `p-2`, providerId: `ic_2` })] });
        r.stripe.cards.set(`ic_1`, {
            id: `ic_1`,
            status: `active`,
            currency: `usd`,
            last4: `4242`,
            brand: `Visa`,
            exp_month: 12,
            exp_year: 2030,
            number: `4000002500004242`,
            cvc: `123`,
            cardholder: { id: `ich_1`, name: `Ada Lovelace` },
            spending_controls: { spending_limits: [{ amount: 2387, interval: `all_time` }] },
            metadata: { intentic_card: `card-seed` },
        });
        const row = await call(r.routes.cancelCard, { cardId: `card-seed` }, { context: r.context() });
        expect(row).toMatchObject({ id: `card-seed`, status: `canceled` });
        expect(r.stripe.cards.get(`ic_1`)?.status).toBe(`canceled`);
        expect(r.cards[0]?.railCanceledAt).toEqual(NOW);

        expect((await refusal(call(r.routes.cancelCard, { cardId: `card-theirs` }, { context: r.context() }))).code).toBe(`NOT_FOUND`);
        expect(r.cards[1]?.status).toBe(`live`);
    });
});

describe(`an account going`, () => {
    it(`cancels its open cards at both rails, revokes the Link sign-in and switches the cardholder off, and throws for none of it`, async () => {
        const r = rig({
            accounts: [linked()],
            cards: [
                storedCard({ id: `card-i`, providerId: `ic_1`, purchaseId: `p-i` }),
                storedCard({ id: `card-l`, rail: `link`, providerId: `lsrq_1`, purchaseId: `p-l` }),
                storedCard({ id: `card-done`, providerId: `ic_9`, purchaseId: `p-done`, status: `used` }),
            ],
        });
        r.stripe.cards.set(`ic_1`, {
            id: `ic_1`,
            status: `active`,
            currency: `usd`,
            last4: `4242`,
            brand: `Visa`,
            exp_month: 12,
            exp_year: 2030,
            number: `4000002500004242`,
            cvc: `123`,
            cardholder: { id: `ich_1`, name: `Ada Lovelace` },
            spending_controls: { spending_limits: [{ amount: 2387, interval: `all_time` }] },
            metadata: { intentic_card: `card-i` },
        });
        r.link.spends.set(`lsrq_1`, {
            id: `lsrq_1`,
            status: `approved`,
            amount: 2340,
            currency: `usd`,
            merchant_url: `https://shop.example.com`,
            merchant_name: `Shop`,
            credential_type: `card`,
            approval_url: `https://app.link.test/approve/lsrq_1`,
            context: ``,
            buffer_amount: undefined,
            idempotency_key: `card-l`,
        });
        const kit = { config, prisma: r.prisma, fetch: railsFetch(r.stripe, r.link), logger: silentLogger, now: NOW };
        await releaseWalletCards(kit, `user-1`);
        expect(r.stripe.cards.get(`ic_1`)?.status).toBe(`canceled`);
        expect(r.link.spends.get(`lsrq_1`)?.status).toBe(`canceled`);
        expect(r.cards.map((card) => card.status)).toEqual([`canceled`, `canceled`, `used`]);
        expect(r.link.knobs.revoked).toEqual([`rt-1`]);
        expect(r.accounts[0]).toMatchObject({ linkAccessToken: null, linkRefreshToken: null });
        expect(r.stripe.cardholders.get(`ich_1`)?.status).toBe(`inactive`);

        // Stripe out: the erase goes on regardless.
        const down = rig({ accounts: [storedAccount()], cards: [storedCard({ providerId: `ic_1` })] });
        down.stripe.knobs.down = true;
        await releaseWalletCards({ ...kit, prisma: down.prisma, fetch: railsFetch(down.stripe, down.link) }, `user-1`);
        expect(down.cards[0]?.status).toBe(`live`);
    });
});
