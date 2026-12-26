import { createHmac } from "node:crypto";
import type { WalletApproval, WalletCard, WalletCardAccount } from "@intentic/prisma";
import { z } from "zod";
import type { Config } from "../../config.js";
import { encryptSecret } from "../../crypto.js";
import { approvalOf, NOW, walletConfig } from "../wallet.testing.js";

/* THE CARD SUITES' COMMON GROUND (2026-12-21): the platform config with both card rails on, rows to seed (wallet.testing.ts
 * holds them), and in-process stand-ins of Stripe Issuing and of Link that speak their wire shapes over a fetch the
 * routes are handed. Neither stand-in is reached over a network, and neither is the real service: the suites pin what the
 * platform sends and how it reads the answers. */

const STRIPE_URL = `https://stripe.test`;
const LINK_API = `https://api.link.test`;
const LINK_LOGIN = `https://login.link.test`;
const WEBHOOK_SECRET = `whsec_test`;

export const cardConfig = (over: { issuing?: boolean; link?: boolean; currency?: string; attested?: boolean } = {}): Config => {
    const base = walletConfig();
    return {
        ...base,
        // A secrets key, so the suites see the Link tokens written encrypted.
        secrets: { ...base.secrets, key: `cards-suite-secrets-key` },
        walletCards: {
            stripeKey: over.issuing === false ? `` : `sk_test_cards`,
            stripeWebhookSecret: over.issuing === false ? `` : WEBHOOK_SECRET,
            stripeApiUrl: STRIPE_URL,
            currency: over.currency ?? `usd`,
            stripePanAttested: over.attested ?? true,
            bufferPercent: 2,
            lifeMinutes: 15,
        },
        link: { clientId: over.link === false ? `` : `lwlpk_test`, apiUrl: LINK_API, loginUrl: LINK_LOGIN },
    };
};

export const storedCard = (over: Partial<WalletCard> = {}): WalletCard => ({
    id: `card-1`,
    userId: `user-1`,
    rail: `issuing`,
    status: `live`,
    merchantHost: `shop.example.com`,
    merchantUrl: `https://shop.example.com/checkout`,
    amountMinor: 2340,
    limitMinor: 2387,
    currency: `usd`,
    providerId: `ic_1`,
    last4: `4242`,
    brand: `Visa`,
    expMonth: 12,
    expYear: 2030,
    expiresAt: new Date(NOW.getTime() + 10 * 60_000),
    purchaseId: over.id === undefined ? `purchase-0001` : `purchase-${over.id}`,
    approvalId: null,
    approved: `session`,
    sandboxId: `sbx-1`,
    conversationId: null,
    authorizedMinor: 0,
    verificationAuths: 0,
    spentMinor: null,
    merchantName: null,
    transactionIds: [],
    approvalUrl: null,
    reason: null,
    usedAt: null,
    railCanceledAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...over,
});

export const storedAccount = (over: Partial<WalletCardAccount> = {}): WalletCardAccount => ({
    id: `account-1`,
    userId: `user-1`,
    stripeCardholderId: `ich_1`,
    linkAccessToken: null,
    linkRefreshToken: null,
    linkTokenExpiresAt: null,
    linkEmail: null,
    linkDeviceCode: null,
    linkDeviceUrl: null,
    linkUserCode: null,
    linkDeviceExpiresAt: null,
    linkDeviceInterval: null,
    linkDevicePolledAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...over,
});

// An account whose Link wallet is connected under at-1 / rt-1, as the device sign-in leaves it.
export const linkedAccount = (over: Partial<WalletCardAccount> = {}): WalletCardAccount =>
    storedAccount({
        linkAccessToken: encryptSecret(cardConfig(), `at-1`),
        linkRefreshToken: encryptSecret(cardConfig(), `rt-1`),
        linkTokenExpiresAt: new Date(NOW.getTime() + 60 * 60_000),
        linkEmail: `ada@example.test`,
        ...over,
    });

export const cardSubject = (over: { rail?: `issuing` | `link`; merchantHost?: string; amountMinor?: number; currency?: string } = {}) => ({
    kind: `card` as const,
    rail: `issuing` as const,
    merchantHost: `shop.example.com`,
    amountMinor: 2340,
    currency: `usd`,
    ...over,
});

export const cardApproval = (over: Partial<WalletApproval> = {}, subject: Parameters<typeof cardSubject>[0] = {}): WalletApproval =>
    approvalOf(cardSubject(subject), { id: `approval-card`, ...over });

/* STRIPE ISSUING, IN PROCESS. Cards and cardholders as Stripe answers them; every request recorded with its form and
 * headers. An idempotency key answers its first card again, as Stripe does. `lose` drops the next answer of a call (it
 * still happens), the way a timeout loses one; `down` answers nothing at all. */

interface StripeRequest {
    readonly method: string;
    readonly path: string;
    readonly form: URLSearchParams;
    readonly headers: Headers;
}

interface FakeIssuingCard {
    id: string;
    status: string;
    currency: string;
    last4: string;
    brand: string;
    exp_month: number;
    exp_year: number;
    number: string;
    cvc: string;
    cardholder: { id: string; name: string };
    spending_controls: { spending_limits: { amount: number; interval: string }[] };
}

interface FakeCardholder {
    id: string;
    name: string;
    status: string;
    email: string;
    country: string;
    pastDue: string[];
}

interface StripeKnobs {
    // Stripe refuses the next card create, in these words.
    refuseCreate: string | undefined;
    // The next call whose "METHOD path" starts so happens, and its answer is lost.
    lose: string | undefined;
    down: boolean;
    // What a new cardholder's requirements.past_due names.
    pastDue: string[];
}

const answer = (text: string, status = 200): Response => new Response(text, { status, headers: { "content-type": `application/json` } });
const stripeRefusal = (message: string, status: number): Response => answer(JSON.stringify({ error: { message, type: `invalid_request_error` } }), status);
const field = (form: URLSearchParams, name: string): string => form.get(name) ?? ``;
const bodyText = (init: RequestInit | undefined): string => String(init?.body ?? ``);

export const fakeStripe = () => {
    const requests: StripeRequest[] = [];
    const cards = new Map<string, FakeIssuingCard>();
    const byKey = new Map<string, string>();
    const cardholders = new Map<string, FakeCardholder>();
    const knobs: StripeKnobs = { refuseCreate: undefined, lose: undefined, down: false, pastDue: [] };
    // Without expand[], Stripe leaves the number and CVC out (JSON drops the undefined).
    const cardJson = (card: FakeIssuingCard, details: boolean): string => JSON.stringify(details ? card : { ...card, number: undefined, cvc: undefined });
    const holderJson = (holder: FakeCardholder): string =>
        JSON.stringify({
            id: holder.id,
            name: holder.name,
            status: holder.status,
            email: holder.email,
            billing: { address: { country: holder.country } },
            requirements: { past_due: holder.pastDue },
        });
    // A live card of $23.40 and its buffer, as an earlier create left it.
    const seedCard = (id = `ic_1`): FakeIssuingCard => {
        const card: FakeIssuingCard = {
            id,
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
        };
        cards.set(id, card);
        return card;
    };
    const createCard = (form: URLSearchParams, key: string): Response => {
        const prior = cards.get(byKey.get(key) ?? ``);
        if (prior !== undefined) {
            return answer(cardJson(prior, false));
        }
        if (knobs.refuseCreate !== undefined) {
            return stripeRefusal(knobs.refuseCreate, 400);
        }
        const id = `ic_${cards.size + 1}`;
        const holder = cardholders.get(field(form, `cardholder`));
        const card = Object.assign(seedCard(id), {
            status: form.get(`status`) ?? `inactive`,
            currency: field(form, `currency`),
            cardholder: { id: field(form, `cardholder`), name: holder?.name ?? `Ada Lovelace` },
            spending_controls: {
                spending_limits: [
                    { amount: Number(field(form, `spending_controls[spending_limits][0][amount]`)), interval: field(form, `spending_controls[spending_limits][0][interval]`) },
                ],
            },
        });
        byKey.set(key, id);
        return answer(cardJson(card, false));
    };
    const cardRoute = (method: string, url: URL, id: string, form: URLSearchParams): Response => {
        const card = cards.get(id);
        if (card === undefined) {
            return stripeRefusal(`No such card: ${id}`, 404);
        }
        if (method === `GET`) {
            const expand = url.searchParams.getAll(`expand[]`);
            return answer(cardJson(card, expand.includes(`number`) && expand.includes(`cvc`)));
        }
        if (card.status === `canceled`) {
            return stripeRefusal(`This card has been canceled and cannot be updated.`, 400);
        }
        card.status = form.get(`status`) ?? card.status;
        return answer(cardJson(card, false));
    };
    const createHolder = (form: URLSearchParams): Response => {
        const id = `ich_${cardholders.size + 1}`;
        const holder = { id, name: field(form, `name`), status: `active`, email: field(form, `email`), country: field(form, `billing[address][country]`), pastDue: knobs.pastDue };
        cardholders.set(id, holder);
        return answer(holderJson(holder));
    };
    const holderRoute = (method: string, id: string, form: URLSearchParams): Response => {
        const holder = cardholders.get(id);
        if (holder === undefined) {
            return stripeRefusal(`No such cardholder: ${id}`, 404);
        }
        if (method === `POST`) {
            holder.status = form.get(`status`) ?? holder.status;
            holder.email = form.get(`email`) ?? holder.email;
        }
        return answer(holderJson(holder));
    };
    const handle = (method: string, url: URL, form: URLSearchParams, headers: Headers): Response => {
        const path = url.pathname;
        if (method === `POST` && path === `/v1/issuing/cards`) {
            return createCard(form, headers.get(`idempotency-key`) ?? ``);
        }
        const card = /^\/v1\/issuing\/cards\/([^/]+)$/.exec(path)?.[1];
        if (card !== undefined) {
            return cardRoute(method, url, decodeURIComponent(card), form);
        }
        if (method === `POST` && path === `/v1/issuing/cardholders`) {
            return createHolder(form);
        }
        const holder = /^\/v1\/issuing\/cardholders\/([^/]+)$/.exec(path)?.[1];
        return holder === undefined ? stripeRefusal(`unrouted ${method} ${path}`, 404) : holderRoute(method, decodeURIComponent(holder), form);
    };
    const fetchFn = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
        const url = new URL(String(input));
        const method = init?.method ?? `GET`;
        const headers = new Headers(init?.headers);
        const form = new URLSearchParams(bodyText(init));
        requests.push({ method, path: url.pathname + url.search, form, headers });
        if (knobs.down) {
            throw new TypeError(`fetch failed`);
        }
        const response = handle(method, url, form, headers);
        if (knobs.lose !== undefined && `${method} ${url.pathname}`.startsWith(knobs.lose)) {
            knobs.lose = undefined;
            throw new DOMException(`The operation timed out.`, `TimeoutError`);
        }
        return response;
    };
    cardholders.set(`ich_1`, { id: `ich_1`, name: `Ada Lovelace`, status: `active`, email: `ada@example.test`, country: `US`, pastDue: [] });
    return { fetch: fetchFn, requests, cards, cardholders, knobs, seedCard };
};

/* LINK, IN PROCESS: the device sign-in on its login host and the spend requests on its API host. Access tokens are
 * valid while listed; a refresh token works once and is replaced (rotation). */

interface FakeSpend {
    id: string;
    status: string;
    amount: number;
    currency: string;
    merchant_url: string;
    credential_type: string;
    approval_url: string;
    buffer_amount: number | undefined;
}

interface LinkKnobs {
    // What the next /device/token polls answer (an OAuth error each), in order; tokens once it runs out.
    polls: string[];
    expiresIn: number;
    rotated: number;
    // Link refuses buffer_amount as an unknown parameter.
    refuseBuffer: boolean;
    cardValidUntil: string | undefined;
    // An approved request answers another amount than asked: a Link that does not match the purchase.
    tamperAmount: boolean;
    revoked: string[];
}

const LinkRequestBodySchema = z.record(z.string(), z.union([z.string(), z.number(), z.boolean()]));
type LinkRequestBody = z.infer<typeof LinkRequestBodySchema>;

interface LinkRequest {
    readonly method: string;
    readonly path: string;
    readonly body: LinkRequestBody;
    readonly headers: Headers;
}

export const fakeLink = () => {
    const requests: LinkRequest[] = [];
    const access = new Set<string>([`at-1`]);
    const refresh = new Set<string>([`rt-1`]);
    const spends = new Map<string, FakeSpend>();
    const keys = new Set<string>();
    const knobs: LinkKnobs = { polls: [], expiresIn: 3600, rotated: 1, refuseBuffer: false, cardValidUntil: undefined, tamperAmount: false, revoked: [] };
    const linkRefusal = (code: string, status: number, param?: string): Response => answer(JSON.stringify({ error: { code, message: code, param } }), status);
    const spendJson = (spend: FakeSpend, withCard: boolean): string => {
        const shown = {
            id: spend.id,
            status: spend.status,
            amount: knobs.tamperAmount ? spend.amount + 1 : spend.amount,
            currency: spend.currency,
            merchant_url: spend.merchant_url,
            credential_type: spend.credential_type,
            approval_url: spend.approval_url,
            card: withCard && spend.status === `approved` ? linkCard() : undefined,
        };
        return JSON.stringify(shown);
    };
    const linkCard = () => ({
        id: `lcard_1`,
        brand: `mastercard`,
        number: `5555555555554444`,
        cvc: `321`,
        exp_month: 11,
        exp_year: 2031,
        valid_until: knobs.cardValidUntil ?? new Date(NOW.getTime() + 60 * 60_000).toISOString(),
        billing_address: { name: `Ada Lovelace` },
    });
    const tokens = (): Response => {
        knobs.rotated += 1;
        const at = `at-${knobs.rotated}`;
        const rt = `rt-${knobs.rotated}`;
        access.add(at);
        refresh.add(rt);
        return answer(JSON.stringify({ access_token: at, refresh_token: rt, expires_in: knobs.expiresIn, token_type: `Bearer` }));
    };
    const oauthError = (error: string): Response => answer(JSON.stringify({ error }), 400);
    const deviceToken = (form: URLSearchParams): Response => {
        if (form.get(`grant_type`) === `refresh_token`) {
            const sent = field(form, `refresh_token`);
            return refresh.delete(sent) ? tokens() : oauthError(`invalid_grant`);
        }
        const next = knobs.polls.shift();
        return next === undefined ? tokens() : oauthError(next);
    };
    const login = (path: string, form: URLSearchParams): Response => {
        switch (path) {
            case `/device/code`:
                return answer(
                    JSON.stringify({ device_code: `dc-1`, user_code: `WXYZ-1234`, verification_uri_complete: `https://login.link.test/device?code=WXYZ-1234`, expires_in: 600, interval: 5 }),
                );
            case `/device/token`:
                return deviceToken(form);
            case `/device/revoke`:
                knobs.revoked.push(field(form, `token`));
                return answer(`{}`);
            default:
                return oauthError(`unrouted`);
        }
    };
    // An approved request of $23.40, as an earlier issue left it.
    const seedSpend = (id: string): void => {
        spends.set(id, {
            id,
            status: `approved`,
            amount: 2340,
            currency: `usd`,
            merchant_url: `https://shop.example.com`,
            credential_type: `card`,
            approval_url: `https://app.link.test/approve/${id}`,
            buffer_amount: undefined,
        });
    };
    // The owner's answer in Link to the request it holds.
    const answers = (status: string): void => {
        for (const spend of spends.values()) {
            spend.status = status;
        }
    };
    const createSpend = (body: LinkRequestBody): Response => {
        if (knobs.refuseBuffer && body[`buffer_amount`] !== undefined) {
            return linkRefusal(`parameter_unknown`, 400, `buffer_amount`);
        }
        const key = String(body[`idempotency_key`]);
        if (keys.has(key)) {
            return linkRefusal(`spend_request_rate_limited`, 429);
        }
        keys.add(key);
        const id = `lsrq_${spends.size + 1}`;
        const buffer = body[`buffer_amount`];
        const spend: FakeSpend = {
            id,
            status: `pending_approval`,
            amount: Number(body[`amount`]),
            currency: String(body[`currency`]),
            merchant_url: String(body[`merchant_url`]),
            credential_type: String(body[`credential_type`]),
            approval_url: `https://app.link.test/approve/${id}`,
            buffer_amount: buffer === undefined ? undefined : Number(buffer),
        };
        spends.set(id, spend);
        return answer(spendJson(spend, false));
    };
    const spendRoute = (url: URL, id: string, action: string | undefined): Response => {
        const spend = spends.get(id);
        if (spend === undefined) {
            return linkRefusal(`resource_missing`, 404);
        }
        if (action !== `/cancel`) {
            return answer(spendJson(spend, url.searchParams.get(`include`) === `card`));
        }
        if (spend.status !== `pending_approval` && spend.status !== `approved`) {
            return linkRefusal(`invalid_state`, 400);
        }
        spend.status = `canceled`;
        return answer(spendJson(spend, false));
    };
    const api = (method: string, url: URL, body: LinkRequestBody, headers: Headers): Response => {
        if (!access.has((headers.get(`authorization`) ?? ``).replace(/^Bearer /, ``))) {
            return linkRefusal(`unauthorized`, 401);
        }
        if (url.pathname === `/userinfo`) {
            return answer(JSON.stringify({ email: `ada@example.test` }));
        }
        if (url.pathname === `/payment-details`) {
            return answer(JSON.stringify({ payment_details: [{ id: `pd_other`, is_default: false }, { id: `pd_default`, is_default: true }] }));
        }
        if (method === `POST` && url.pathname === `/spend_requests`) {
            return createSpend(body);
        }
        const match = /^\/spend_requests\/([^/]+)(\/cancel)?$/.exec(url.pathname);
        return match === null ? linkRefusal(`resource_missing`, 404) : spendRoute(url, decodeURIComponent(match[1] ?? ``), match[2]);
    };
    const fetchFn = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
        const url = new URL(String(input));
        const method = init?.method ?? `GET`;
        const headers = new Headers(init?.headers);
        const raw = bodyText(init);
        const isForm = headers.get(`content-type`)?.startsWith(`application/x-www-form-urlencoded`) === true;
        const form = new URLSearchParams(isForm ? raw : ``);
        const body = isForm ? Object.fromEntries(form) : LinkRequestBodySchema.parse(raw === `` ? {} : JSON.parse(raw));
        requests.push({ method, path: url.pathname + url.search, body, headers });
        return url.origin === LINK_LOGIN ? login(url.pathname, form) : api(method, url, body, headers);
    };
    return { fetch: fetchFn, requests, refresh, spends, knobs, seedSpend, answers };
};

// Stripe and Link behind one fetch, by host.
export const railsFetch = (stripe: ReturnType<typeof fakeStripe>, link: ReturnType<typeof fakeLink>): typeof fetch => {
    const routed = (input: string | URL | Request, init?: RequestInit): Promise<Response> =>
        new URL(String(input)).origin === STRIPE_URL ? stripe.fetch(input, init) : link.fetch(input, init);
    // SAFETY: the card code calls fetch(url, init) and nothing else of fetch's surface (no preconnect).
    return routed as typeof fetch;
};

// A Stripe-Signature header over `payload`, as Stripe signs a webhook: v1 = HMAC-SHA256(secret, `{t}.{payload}`).
export const stripeSignature = (payload: string, at: Date = NOW, secret: string = WEBHOOK_SECRET): string => {
    const t = Math.floor(at.getTime() / 1000);
    return `t=${t},v1=${createHmac(`sha256`, secret).update(`${t}.${payload}`).digest(`hex`)}`;
};
