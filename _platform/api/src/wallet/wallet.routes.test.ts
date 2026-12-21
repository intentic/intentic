import { walletApprovalDigest } from "@intentic/sandbox-contract/protocol/wallet/wallet-approval";
import { WalletAddressSchema, WalletPaymentsSchema, WalletSignatureSchema } from "@intentic/api-contract/ingress";
import { Hono } from "hono";
import { z } from "zod";
import type { Logger } from "pino";
import type { Config } from "../config.js";
import type { ChainReader } from "./wallet-chain.js";
import type { CustodyGateway } from "./wallet-custody.js";
import { EXPIRY_MARGIN_MS } from "./wallet-ledger.js";
import { walletHttpRoutes } from "./wallet.routes.js";
import {
    ADDRESS,
    fakeChain,
    fakeCustody,
    fakeWalletStore,
    NOW,
    PAY_TO,
    seededWallet,
    silentLogger,
    type StoredApproval,
    storedPayment,
    USDC_BASE,
    walletConfig,
} from "./wallet.testing.js";

// The signer is the only real fence around an agent's spending; the daemon's own checks are UX. Pins every signature a
// compromised sandbox must never obtain: over the ceiling, past the daily cap, to a denied or unlisted host without the
// owner's approval, under somebody else's or a stale approval, on someone else's wallet, on non-USDC, or too long-lived.

const config = walletConfig();

const app = (deps: { prisma: ReturnType<typeof fakeWalletStore>[`prisma`]; custody?: CustodyGateway; chain?: ChainReader; config?: Config }) => {
    // Mounted the way app.ts mounts it — behind the request-logger middleware — so `c.get('logger')` is the Logger
    // these routes declare in their Variables rather than undefined.
    const host = new Hono<{ Variables: { logger: Logger } }>();
    host.use(`*`, async (c, next) => {
        c.set(`logger`, silentLogger);
        await next();
    });
    host.route(
        `/`,
        walletHttpRoutes({ config: deps.config ?? config, prisma: deps.prisma, custody: deps.custody ?? fakeCustody(), chain: deps.chain ?? fakeChain(), now: () => NOW }),
    );
    return (path: string, body: unknown, token = `tok`) =>
        host.request(path, {
            method: `POST`,
            headers: { "content-type": `application/json`, "x-intentic-connect": token },
            body: JSON.stringify(body),
        });
};

const errorOf = async (response: Response): Promise<string> => z.object({ error: z.string() }).parse(await response.json()).error;
// The answers read as the contract says them: the sandbox's own client parses them the same way.
const signedOf = async (response: Response) => WalletSignatureSchema.parse(await response.json());
const idsOf = async (response: Response) => WalletPaymentsSchema.parse(await response.json()).payments.map((row) => row.id);

const NONCE = `0x${`f3`.repeat(32)}`;

// A well-formed $0.10 authorization inside every default cap; the baseline each test perturbs.
const signBody = (over: Record<string, unknown> = {}, authOver: Record<string, unknown> = {}) => ({
    network: `eip155:8453`,
    asset: USDC_BASE,
    domainName: `USD Coin`,
    domainVersion: `2`,
    amountUsd: `0.10`,
    host: `api.example.com`,
    authorization: {
        from: ADDRESS,
        to: PAY_TO,
        value: `100000`,
        validAfter: String(Math.floor(NOW.getTime() / 1000) - 60),
        validBefore: String(Math.floor(NOW.getTime() / 1000) + 60),
        nonce: NONCE,
        ...authOver,
    },
    ...over,
});

// $0.50 to api.example.com: over a $0.25 pay-without-asking ceiling, inside every cap.
const OVER_UNASKED = [{ amountUsd: `0.50` }, { value: `500000` }] as const;
const paymentDigest = (amountUsd = `0.50`, host = `api.example.com`) =>
    walletApprovalDigest({ kind: `payment`, network: `eip155:8453`, payTo: PAY_TO, amountUsd, host });

const approval = (over: Partial<StoredApproval> = {}): StoredApproval => ({
    id: `approval-1`,
    userId: `user-1`,
    digest: paymentDigest(),
    kind: `payment`,
    network: `eip155:8453`,
    payTo: PAY_TO,
    amountUsd: `0.50`,
    host: `api.example.com`,
    sandboxId: `sbx-1`,
    item: `card-1`,
    method: `session`,
    credentialId: null,
    expiresAt: new Date(NOW.getTime() + 5 * 60_000),
    spentAt: null,
    createdAt: NOW,
    ...over,
});

describe(`signing within the caps`, () => {
    it("signs a payment inside the caps, records it against the day, and answers the row's id", async () => {
        const { prisma, payments } = fakeWalletStore({ wallets: [seededWallet()] });
        const response = await app({ prisma })(`/sign`, signBody({ conversationId: `conv-7` }));
        expect(response.status).toBe(200);
        const answer = await signedOf(response);
        expect(answer.signature).toMatch(/^0x[0-9a-f]{130}$/);
        // Written with the payment, not after it: tomorrow's cap arithmetic and the chain's catch-up read this row.
        expect(payments).toHaveLength(1);
        expect(payments[0]).toMatchObject({
            id: answer.paymentId,
            day: `2026-08-19`,
            amountUsd: `0.10`,
            host: `api.example.com`,
            payTo: PAY_TO,
            kind: `x402`,
            status: `signed`,
            nonce: NONCE,
            validBefore: new Date((Math.floor(NOW.getTime() / 1000) + 60) * 1000),
            approved: `unasked`,
            approvalId: null,
            sandboxId: `sbx-1`,
            conversationId: `conv-7`,
        });
    });

    it("signs exactly the EIP-3009 typed data, in the token's own domain, keyed by the payment for idempotency", async () => {
        const custody = fakeCustody();
        const { prisma, payments } = fakeWalletStore({ wallets: [seededWallet()] });
        await app({ prisma, custody })(`/sign`, signBody());
        expect(custody.signTypedData).toHaveBeenCalledWith(
            `cw-1`,
            expect.objectContaining({
                primaryType: `TransferWithAuthorization`,
                // chainId and verifyingContract come from the platform's own table, never the caller: a challenge can't
                // redirect the signature to another chain or contract.
                domain: { name: `USD Coin`, version: `2`, chainId: 8453, verifyingContract: USDC_BASE },
                message: expect.objectContaining({ from: ADDRESS, to: PAY_TO, value: `100000` }),
            }),
            payments[0]?.id,
        );
    });

    it("refuses a payment over the wallet's per-payment ceiling, approval or not", async () => {
        const { prisma, payments } = fakeWalletStore({
            wallets: [seededWallet({ unaskedMaxUsd: `5.00` })],
            approvals: [approval({ digest: paymentDigest(`2.00`), amountUsd: `2.00` })],
        });
        const response = await app({ prisma })(`/sign`, signBody({ amountUsd: `2.00`, approvalId: `approval-1` }, { value: `2000000` }));
        expect(response.status).toBe(403);
        const error = await errorOf(response);
        expect(error).toContain(`2.00`);
        expect(error).toContain(`1.00`);
        expect(payments).toHaveLength(0);
    });

    it("refuses a payment that would pass the day's cap, counting signed and settled rows but not expired ones or withdrawals", async () => {
        const { prisma, payments } = fakeWalletStore({
            wallets: [seededWallet()],
            payments: [
                storedPayment({ id: `p1`, amountUsd: `2.45`, status: `signed`, nonce: `0x${`02`.repeat(32)}` }),
                storedPayment({ id: `p2`, amountUsd: `2.50`, status: `settled`, nonce: `0x${`03`.repeat(32)}` }),
                // Nothing moved for these, or not on an agent's account: they hold no cap.
                storedPayment({ id: `p3`, amountUsd: `4.00`, status: `expired`, nonce: `0x${`04`.repeat(32)}` }),
                storedPayment({ id: `p4`, amountUsd: `40.00`, kind: `withdraw`, status: `settled`, nonce: `0x${`05`.repeat(32)}` }),
            ],
        });
        const response = await app({ prisma })(`/sign`, signBody());
        expect(response.status).toBe(403);
        const error = await errorOf(response);
        expect(error).toContain(`5.00`);
        expect(error).toContain(`4.95`);
        expect(payments).toHaveLength(4);
    });

    it("frees the cap a lapsed signature held before counting the day: no timer did it, the next signature asks the chain", async () => {
        const lapsedRow = () =>
            storedPayment({ id: `lapsed`, amountUsd: `4.95`, nonce: `0x${`02`.repeat(32)}`, validBefore: new Date(NOW.getTime() - EXPIRY_MARGIN_MS - 1) });
        const freed = fakeWalletStore({ wallets: [seededWallet()], payments: [lapsedRow()] });
        expect((await app({ prisma: freed.prisma })(`/sign`, signBody())).status).toBe(200);
        expect(freed.payments.find((row) => row.id === `lapsed`)?.status).toBe(`expired`);
        // A chain that cannot be read leaves the row holding the cap: the safe side.
        const held = fakeWalletStore({ wallets: [seededWallet()], payments: [lapsedRow()] });
        const response = await app({ prisma: held.prisma, chain: fakeChain({ down: true }) })(`/sign`, signBody());
        expect(response.status).toBe(403);
        expect(await errorOf(response)).toContain(`4.95`);
        expect(held.payments.map((row) => row.status)).toEqual([`signed`]);
    });

    it("frees the cap an expired signature held", async () => {
        const { prisma } = fakeWalletStore({
            wallets: [seededWallet()],
            payments: [storedPayment({ amountUsd: `4.95`, status: `expired` })],
        });
        expect((await app({ prisma })(`/sign`, signBody())).status).toBe(200);
    });

    /* A DATABASE THAT FAILS IS NOT A CAP THAT REFUSED: the sandbox relays a 403 as policy, and nobody would look further. */
    it("answers a failed cap transaction with 503, never the cap's 403, and signs nothing", async () => {
        const custody = fakeCustody();
        const { prisma, db, payments } = fakeWalletStore({ wallets: [seededWallet()] });
        db.$transaction.mockRejectedValueOnce(new Error(`could not serialize access due to concurrent update`));
        const response = await app({ prisma, custody })(`/sign`, signBody());
        expect(response.status).toBe(503);
        expect(await errorOf(response)).toBe(`the daily cap could not be checked; nothing was signed, try again`);
        expect(custody.signTypedData).not.toHaveBeenCalled();
        expect(payments).toHaveLength(0);
    });

    it("signs the very same authorization again under its first row, counted once, and refuses its nonce for anything else", async () => {
        const { prisma, payments } = fakeWalletStore({ wallets: [seededWallet()] });
        const request = app({ prisma });
        const first = await signedOf(await request(`/sign`, signBody()));
        const again = await request(`/sign`, signBody());
        expect(again.status).toBe(200);
        expect((await signedOf(again)).paymentId).toBe(first.paymentId);
        expect(payments).toHaveLength(1);
        const other = await request(`/sign`, signBody({ amountUsd: `0.20` }, { value: `200000` }));
        expect(other.status).toBe(409);
        expect(payments).toHaveLength(1);
    });
});

describe(`the owner's host lists and approvals`, () => {
    it("refuses a host on the deny list, a subdomain included, whatever the amount", async () => {
        const { prisma, payments } = fakeWalletStore({ wallets: [seededWallet({ denyHosts: [`example.com`] })] });
        const response = await app({ prisma })(`/sign`, signBody({ host: `API.Example.com.` }));
        expect(response.status).toBe(403);
        expect(await errorOf(response)).toContain(`deny list`);
        expect(payments).toHaveLength(0);
    });

    it("asks for the owner's approval (428 approval_required) over the pay-without-asking ceiling", async () => {
        const custody = fakeCustody();
        const { prisma, payments } = fakeWalletStore({ wallets: [seededWallet({ unaskedMaxUsd: `0.25` })] });
        const response = await app({ prisma, custody })(`/sign`, signBody(...OVER_UNASKED));
        expect(response.status).toBe(428);
        const error = await errorOf(response);
        expect(error.startsWith(`approval_required:`)).toBe(true);
        expect(error).toContain(`$0.25`);
        expect(custody.signTypedData).not.toHaveBeenCalled();
        expect(payments).toHaveLength(0);
    });

    it("asks for approval for a host off a non-empty allow list, and pays a host the list covers unasked", async () => {
        const { prisma } = fakeWalletStore({ wallets: [seededWallet({ allowHosts: [`example.com`] })] });
        const request = app({ prisma });
        const off = await request(`/sign`, signBody({ host: `api.other.test` }));
        expect(off.status).toBe(428);
        expect(await errorOf(off)).toContain(`allow list`);
        expect((await request(`/sign`, signBody())).status).toBe(200);
    });

    it("signs under an approval of exactly this payment, spends it in the same transaction, and records how it was given", async () => {
        const { prisma, payments, approvals } = fakeWalletStore({
            wallets: [seededWallet({ unaskedMaxUsd: `0.25` })],
            approvals: [approval({ method: `passkey` })],
        });
        const response = await app({ prisma })(`/sign`, signBody({ ...OVER_UNASKED[0], approvalId: `approval-1` }, OVER_UNASKED[1]));
        expect(response.status).toBe(200);
        expect(approvals[0]?.spentAt).toEqual(NOW);
        expect(payments[0]).toMatchObject({ approvalId: `approval-1`, approved: `passkey` });
        // One approval, one signature: the same approval cannot release a second payment.
        const second = await app({ prisma })(`/sign`, signBody({ ...OVER_UNASKED[0], approvalId: `approval-1` }, { ...OVER_UNASKED[1], nonce: `0x${`aa`.repeat(32)}` }));
        expect(second.status).toBe(428);
        expect(await errorOf(second)).toContain(`already spent`);
    });

    it.each([
        [`another amount`, approval({ digest: paymentDigest(`0.40`) }), `another amount`],
        [`another host`, approval({ digest: paymentDigest(`0.50`, `evil.example.net`) }), `another amount`],
        [`a lapsed one`, approval({ expiresAt: new Date(NOW.getTime() - 1) }), `expired`],
        [`somebody else's`, approval({ userId: `user-2` }), `no such approval`],
        [`a withdrawal's`, approval({ kind: `withdraw` }), `another amount`],
    ])("refuses an approval for %s, leaving it unspent", async (_label, given, said) => {
        const { prisma, payments, approvals } = fakeWalletStore({ wallets: [seededWallet({ unaskedMaxUsd: `0.25` })], approvals: [given] });
        const response = await app({ prisma })(`/sign`, signBody({ ...OVER_UNASKED[0], approvalId: `approval-1` }, OVER_UNASKED[1]));
        expect(response.status).toBe(428);
        expect(await errorOf(response)).toContain(said);
        expect(payments).toHaveLength(0);
        expect(approvals[0]?.spentAt).toBeNull();
    });

    it("refuses a session-made approval where the wallet asks for a passkey", async () => {
        const { prisma } = fakeWalletStore({ wallets: [seededWallet({ unaskedMaxUsd: `0.25`, requirePasskey: true })], approvals: [approval()] });
        const response = await app({ prisma })(`/sign`, signBody({ ...OVER_UNASKED[0], approvalId: `approval-1` }, OVER_UNASKED[1]));
        expect(response.status).toBe(428);
        expect(await errorOf(response)).toContain(`passkey`);
    });

    it("signs a payment that needs no approval unasked even when a stale approval rides along", async () => {
        const { prisma, payments } = fakeWalletStore({ wallets: [seededWallet()], approvals: [approval({ expiresAt: new Date(NOW.getTime() - 1) })] });
        const response = await app({ prisma })(`/sign`, signBody({ approvalId: `approval-1` }));
        expect(response.status).toBe(200);
        expect(payments[0]).toMatchObject({ approved: `unasked`, approvalId: null });
    });

    it("drops the payment row and gives the approval back when the custody provider refuses, so a failed sign eats nothing", async () => {
        const { prisma, payments, approvals } = fakeWalletStore({ wallets: [seededWallet({ unaskedMaxUsd: `0.25` })], approvals: [approval()] });
        const custody = fakeCustody({
            signTypedData: async () => {
                throw new Error(`wallet frozen`);
            },
        });
        const response = await app({ prisma, custody })(`/sign`, signBody({ ...OVER_UNASKED[0], approvalId: `approval-1` }, OVER_UNASKED[1]));
        expect(response.status).toBe(502);
        expect(await errorOf(response)).toBe(`wallet frozen`);
        expect(payments).toHaveLength(0);
        expect(approvals[0]?.spentAt).toBeNull();
    });
});

describe(`what the caller cannot claim`, () => {
    it("refuses to sign for a wallet that is not this account's", async () => {
        const { prisma } = fakeWalletStore({ wallets: [seededWallet()] });
        const response = await app({ prisma })(`/sign`, signBody({}, { from: `0x0000000000000000000000000000000000000001` }));
        expect(response.status).toBe(403);
    });

    it("refuses a token that is not USDC, however well-formed the request is", async () => {
        const { prisma } = fakeWalletStore({ wallets: [seededWallet()] });
        const response = await app({ prisma })(`/sign`, signBody({ asset: `0xdAC17F958D2ee523a2206206994597C13D831ec7` }));
        expect(response.status).toBe(400);
        expect(await errorOf(response)).toContain(USDC_BASE);
    });

    it("refuses when the stated amount and the authorization's value disagree", async () => {
        const { prisma } = fakeWalletStore({ wallets: [seededWallet()] });
        // States ten cents, moves ten dollars — the mismatch caps would otherwise be checked against instead of caught here.
        expect((await app({ prisma })(`/sign`, signBody({}, { value: `10000000` }))).status).toBe(400);
    });

    it("refuses an over-long validity window rather than trimming it", async () => {
        const { prisma } = fakeWalletStore({ wallets: [seededWallet()] });
        const response = await app({ prisma })(`/sign`, signBody({}, { validBefore: String(Math.floor(NOW.getTime() / 1000) + 4000) }));
        expect(response.status).toBe(400);
        expect(await errorOf(response)).toMatch(/\d+s/);
    });

    it("refuses an already-expired authorization", async () => {
        const { prisma } = fakeWalletStore({ wallets: [seededWallet()] });
        const response = await app({ prisma })(`/sign`, signBody({}, { validAfter: `1000`, validBefore: String(Math.floor(NOW.getTime() / 1000) - 10) }));
        expect(response.status).toBe(400);
    });

    it("answers an unknown sandbox with 404, teaching a prober nothing", async () => {
        const { prisma } = fakeWalletStore({ wallets: [seededWallet()] });
        const request = app({ prisma });
        expect((await request(`/sign`, signBody(), `wrong`)).status).toBe(404);
        expect((await request(`/settle`, { paymentId: `p-seed`, seen: `unknown` }, `wrong`)).status).toBe(404);
        expect((await request(`/payments`, { network: `eip155:8453` }, `wrong`)).status).toBe(404);
        expect((await request(`/status`, { network: `eip155:8453` }, `wrong`)).status).toBe(404);
    });

    it("404s everything when no custody provider is configured, and when the CDP one lacks a credential", async () => {
        const { prisma } = fakeWalletStore({ wallets: [seededWallet()] });
        const off = walletConfig({ custodyUrl: ``, custodyKey: `` });
        const cdpHalf = { ...walletConfig({ custodyProvider: `cdp` }), cdp: { ...config.cdp, apiKeyId: `id`, apiKeySecret: `secret`, walletSecret: `` } };
        for (const disabled of [off, cdpHalf]) {
            const request = app({ prisma, config: disabled });
            expect((await request(`/sign`, signBody())).status).toBe(404);
            expect((await request(`/ensure`, { network: `eip155:8453` })).status).toBe(404);
            expect((await request(`/status`, { network: `eip155:8453` })).status).toBe(404);
        }
    });
});

/* THE SANDBOX CANNOT SET ITS OWN CEILING. The ensure used to carry the card's caps and write them onto the row. */
describe(`ensure`, () => {
    it("creates one wallet per account and network, and a repeat ensure returns it without touching its caps", async () => {
        const { prisma, wallets, db } = fakeWalletStore();
        const request = app({ prisma });
        const first = await request(`/ensure`, { network: `eip155:8453` });
        expect(first.status).toBe(200);
        expect(WalletAddressSchema.parse(await first.json()).address).toBe(ADDRESS);
        expect(wallets[0]).toMatchObject({ perPaymentMaxUsd: `1.00`, dailyCapUsd: `5.00`, unaskedMaxUsd: `1.00`, requirePasskey: false });
        // The owner raised the caps over their session in the meantime; the sandbox's next ensure must not be a way to
        // restate them, however much it asks for.
        Object.assign(wallets[0] ?? {}, { perPaymentMaxUsd: `2.00`, dailyCapUsd: `20.00` });
        const second = await request(`/ensure`, { network: `eip155:8453`, policy: { perPaymentMaxUsd: `1000000.00`, dailyCapUsd: `1000000.00` } });
        expect(second.status).toBe(200);
        expect(wallets).toHaveLength(1);
        expect(wallets[0]).toMatchObject({ perPaymentMaxUsd: `2.00`, dailyCapUsd: `20.00` });
        expect(db.wallet.update).not.toHaveBeenCalled();
    });

    it("refuses a network this platform does not sign for", async () => {
        const { prisma } = fakeWalletStore();
        expect((await app({ prisma })(`/ensure`, { network: `eip155:1` })).status).toBe(400);
    });
});

/* ONLY THE CHAIN MOVES A ROW: the daemon's report adds the hash and hastens the read. */
describe(`settle, payments and status`, () => {
    it("records the reported transaction and settles the row once the chain shows its nonce used", async () => {
        const chain = fakeChain();
        const seeded = storedPayment();
        chain.used.add(seeded.nonce ?? ``);
        const { prisma, payments } = fakeWalletStore({ wallets: [seededWallet()], payments: [seeded] });
        const hash = `0x${`CD`.repeat(32)}`;
        const response = await app({ prisma, chain })(`/settle`, { paymentId: `p-seed`, seen: `settled`, transaction: hash });
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({ id: `p-seed`, status: `settled`, transaction: hash.toLowerCase(), network: `eip155:8453`, kind: `x402` });
        expect(payments[0]).toMatchObject({ status: `settled`, settledAt: NOW });
    });

    it("keeps a reported settlement `signed` while the chain does not show it, and when the chain cannot be read", async () => {
        for (const chain of [fakeChain(), fakeChain({ down: true })]) {
            const { prisma, payments } = fakeWalletStore({ wallets: [seededWallet()], payments: [storedPayment()] });
            const response = await app({ prisma, chain })(`/settle`, { paymentId: `p-seed`, seen: `settled`, transaction: `0x${`cd`.repeat(32)}` });
            expect(response.status).toBe(200);
            expect(await response.json()).toMatchObject({ status: `signed` });
            expect(payments[0]?.status).toBe(`signed`);
        }
    });

    it("answers 404 for a payment of another account", async () => {
        const { prisma } = fakeWalletStore({ wallets: [seededWallet()], payments: [storedPayment({ userId: `user-2` })] });
        expect((await app({ prisma })(`/settle`, { paymentId: `p-seed`, seen: `unknown` })).status).toBe(404);
    });

    it("lists the account's payments newest first, by ids or up to a limit", async () => {
        const { prisma } = fakeWalletStore({
            wallets: [seededWallet()],
            payments: [
                storedPayment({ id: `old`, createdAt: new Date(NOW.getTime() - 60_000), nonce: `0x${`0a`.repeat(32)}` }),
                storedPayment({ id: `new`, createdAt: NOW, nonce: `0x${`0b`.repeat(32)}` }),
                storedPayment({ id: `theirs`, userId: `user-2`, nonce: `0x${`0c`.repeat(32)}` }),
            ],
        });
        const request = app({ prisma });
        expect(await idsOf(await request(`/payments`, { network: `eip155:8453` }))).toEqual([`new`, `old`]);
        expect(await idsOf(await request(`/payments`, { network: `eip155:8453`, limit: 1 }))).toEqual([`new`]);
        expect(await idsOf(await request(`/payments`, { network: `eip155:8453`, ids: [`old`, `theirs`] }))).toEqual([`old`]);
    });

    it("states the policy as stored, today's spend from its own rows, and the balance off the chain", async () => {
        const { prisma } = fakeWalletStore({
            wallets: [seededWallet({ unaskedMaxUsd: `0.25`, allowHosts: [`example.com`], requirePasskey: true })],
            payments: [storedPayment({ amountUsd: `0.30` }), storedPayment({ id: `gone`, amountUsd: `9.00`, status: `expired`, nonce: null })],
        });
        const response = await app({ prisma, chain: fakeChain({ balance: 12_345_678n }) })(`/status`, { network: `eip155:8453` });
        expect(await response.json()).toEqual({
            network: `eip155:8453`,
            address: ADDRESS,
            perPaymentMaxUsd: `1.00`,
            dailyCapUsd: `5.00`,
            unaskedMaxUsd: `0.25`,
            allowHosts: [`example.com`],
            denyHosts: [],
            requirePasskey: true,
            spentTodayUsd: `0.30`,
            balanceUsd: `12.345678`,
        });
    });

    it("leaves the balance out when the chain cannot be read, rather than failing the read", async () => {
        const { prisma } = fakeWalletStore({ wallets: [seededWallet()] });
        const response = await app({ prisma, chain: fakeChain({ down: true }) })(`/status`, { network: `eip155:8453` });
        expect(response.status).toBe(200);
        expect(await response.json()).not.toHaveProperty(`balanceUsd`);
    });
});
