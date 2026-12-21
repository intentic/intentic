import { generateKeyPairSync, sign } from "node:crypto";
import { WalletPaymentsSchema, WalletSvmSignatureSchema } from "@intentic/api-contract/ingress";
import { walletApprovalDigest } from "@intentic/sandbox-contract/protocol/wallet/wallet-approval";
import {
    base58Encode,
    buildSvmTransfer,
    decodeSvmBase64,
    encodeSvmMessage,
    encodeSvmTransaction,
    type SvmMessage,
    type SvmTransferPlan,
    svmSignedBy,
    toBase64,
} from "@intentic/sandbox-contract/protocol/solana/x402-svm";
import { SOLANA_USDC_NETWORKS } from "@intentic/sandbox-contract/x402";
import { Hono } from "hono";
import type { Logger } from "pino";
import { z } from "zod";
import type { ChainReader } from "./wallet-chain.js";
import type { CustodyGateway } from "./wallet-custody.js";
import { walletHttpRoutes } from "./wallet.routes.js";
import { fakeChain, fakeCustody, fakeWalletStore, NOW, seededWallet, silentLogger, type StoredApproval, storedPayment, walletConfig } from "./wallet.testing.js";

// The signer is the only real fence around an agent's spending, and on Solana the custody provider signs whatever it is
// handed. Pins that the platform signs one honest payment and refuses every transaction a compromised sandbox could
// build instead (an extra instruction, another mint, another recipient, another amount, this wallet paying the fee, a
// second transfer), under the same caps, host lists and approvals as a Base payment.

const SOLANA = SOLANA_USDC_NETWORKS[0]!;
const NETWORK = SOLANA.network;

const keyPair = () => {
    // allow(crypto-primitives): a Solana account is an Ed25519 key, which the fake custody provider holds
    const { publicKey, privateKey } = generateKeyPairSync(`ed25519`);
    const { x = `` } = publicKey.export({ format: `jwk` });
    return { address: base58Encode(Buffer.from(x, `base64url`)), key: privateKey };
};

const OWNER = keyPair();
const SPONSOR = keyPair().address;
const MERCHANT = keyPair().address;
const ATTACKER = keyPair().address;
const BLOCKHASH = base58Encode(Uint8Array.from({ length: 32 }, (_, index) => 200 - index));

// A custody provider that signs exactly what it is handed with the owner's key, as CDP does: in the owner's slot.
const signingCustody = (signer = OWNER): CustodyGateway =>
    fakeCustody({
        wallet: jest.fn(async () => ({ id: OWNER.address, address: OWNER.address })),
        signSolanaTransaction: jest.fn(async (_walletId: string, _network: string, transaction: string) => {
            const { messageBytes, message } = decodeSvmBase64(transaction);
            const slot = message.accounts.indexOf(OWNER.address);
            // allow(crypto-primitives): the fake provider's Ed25519 signature, as a Solana signer makes it
            const signature = new Uint8Array(sign(null, messageBytes, signer.key));
            const signatures = message.accounts.slice(0, message.header.requiredSignatures).map((_, index) => (index === slot ? signature : new Uint8Array(64)));
            return toBase64(encodeSvmTransaction(signatures, messageBytes));
        }),
    });

const solanaWallet = (over: Parameters<typeof seededWallet>[0] = {}) => seededWallet({ network: NETWORK, address: OWNER.address, providerWalletId: OWNER.address, ...over });

const app = (deps: { prisma: ReturnType<typeof fakeWalletStore>[`prisma`]; custody?: CustodyGateway; chain?: ChainReader }) => {
    const host = new Hono<{ Variables: { logger: Logger } }>();
    host.use(`*`, async (c, next) => {
        c.set(`logger`, silentLogger);
        await next();
    });
    host.route(
        `/`,
        walletHttpRoutes({ config: walletConfig(), prisma: deps.prisma, custody: deps.custody ?? signingCustody(), chain: deps.chain ?? fakeChain(), now: () => NOW }),
    );
    return (path: string, body: unknown) =>
        host.request(path, { method: `POST`, headers: { "content-type": `application/json`, "x-intentic-connect": `tok` }, body: JSON.stringify(body) });
};

const errorOf = async (response: Response): Promise<string> => z.object({ error: z.string() }).parse(await response.json()).error;

const plan = (over: Partial<SvmTransferPlan> = {}): SvmTransferPlan => ({
    feePayer: SPONSOR,
    owner: OWNER.address,
    payTo: MERCHANT,
    mint: SOLANA.asset,
    decimals: 6,
    amount: 100_000n,
    blockhash: BLOCKHASH,
    memo: `00112233445566778899aabbccddeeff`,
    ...over,
});

const signBody = (transaction: string, over: Record<string, unknown> = {}) => ({
    network: NETWORK,
    transaction,
    payTo: MERCHANT,
    amountUsd: `0.10`,
    host: `api.example.com`,
    ...over,
});

// The honest transaction with its message rewritten, sent unsigned.
const rewritten = (edit: (message: SvmMessage) => SvmMessage): string => {
    const message = edit(decodeSvmBase64(buildSvmTransfer(plan()).transaction).message);
    return toBase64(encodeSvmTransaction([new Uint8Array(64), new Uint8Array(64)], encodeSvmMessage(message)));
};

describe(`signing a Solana payment`, () => {
    it(`signs the one payment it states, in this wallet's slot only, and records it by its message against the day`, async () => {
        const custody = signingCustody();
        const { prisma, payments } = fakeWalletStore({ wallets: [solanaWallet()] });
        const built = buildSvmTransfer(plan());
        const response = await app({ prisma, custody })(`/sign-svm`, signBody(built.transaction, { conversationId: `conv-7` }));
        expect(response.status).toBe(200);
        const answer = WalletSvmSignatureSchema.parse(await response.json());
        const signed = decodeSvmBase64(answer.transaction);
        expect(svmSignedBy(signed, OWNER.address)).toBe(true);
        // The sponsor's slot stays empty for the sponsor: the platform never pays a fee.
        expect(signed.signatures[0]).toEqual(new Uint8Array(64));
        expect(custody.signSolanaTransaction).toHaveBeenCalledWith(OWNER.address, NETWORK, built.transaction, answer.paymentId);
        expect(payments).toEqual([
            expect.objectContaining({
                id: answer.paymentId,
                amountUsd: `0.10`,
                host: `api.example.com`,
                payTo: MERCHANT,
                kind: `x402`,
                status: `signed`,
                nonce: built.messageHash,
                // The chain's height (1,000 in the fake) and two blockhash lifetimes: the platform's own bound.
                lastValidBlockHeight: 1_300n,
                approved: `unasked`,
                conversationId: `conv-7`,
            }),
        ]);
    });

    /* EVERY REWRITE A COMPROMISED SANDBOX COULD SEND, refused before the custody provider sees it, with nothing recorded. */
    const refusals: readonly (readonly [string, () => string, Record<string, unknown>?])[] = [
        [`an extra instruction`, () => rewritten((message) => ({ ...message, instructions: [...message.instructions, message.instructions[3]!] }))],
        [`another mint`, () => buildSvmTransfer(plan({ mint: keyPair().address })).transaction],
        [`another destination than the stated recipient's`, () => buildSvmTransfer(plan({ payTo: ATTACKER })).transaction],
        [`another amount than the stated price`, () => buildSvmTransfer(plan({ amount: 5_000_000n })).transaction],
        [
            `this wallet as the fee payer`,
            () => rewritten((message) => ({ ...message, accounts: [message.accounts[1]!, message.accounts[0]!, ...message.accounts.slice(2)] })),
        ],
        [
            `a second transfer in the memo's place`,
            () =>
                rewritten((message) => ({
                    ...message,
                    instructions: [...message.instructions.slice(0, 3), message.instructions[2]!],
                })),
        ],
        [`a transfer from another wallet's account`, () => buildSvmTransfer(plan({ owner: ATTACKER })).transaction],
    ];

    for (const [what, transaction, over] of refusals) {
        it(`refuses ${what}`, async () => {
            const custody = signingCustody();
            const { prisma, payments } = fakeWalletStore({ wallets: [solanaWallet()] });
            const response = await app({ prisma, custody })(`/sign-svm`, signBody(transaction(), over));
            expect(response.status).toBe(403);
            expect(await errorOf(response)).toContain(`the transaction is not the payment it states`);
            expect(custody.signSolanaTransaction).not.toHaveBeenCalled();
            expect(payments).toHaveLength(0);
        });
    }

    it(`refuses bytes that are no transaction, and a network or provider that has no Solana`, async () => {
        const { prisma } = fakeWalletStore({ wallets: [solanaWallet()] });
        expect(await errorOf(await app({ prisma })(`/sign-svm`, signBody(`AAAA`)))).toContain(`not a Solana transaction`);
        expect((await app({ prisma })(`/sign-svm`, signBody(buildSvmTransfer(plan()).transaction, { network: `eip155:8453` }))).status).toBe(400);
        const generic = await app({ prisma, custody: fakeCustody() })(`/sign-svm`, signBody(buildSvmTransfer(plan()).transaction));
        expect(generic.status).toBe(400);
        expect(await errorOf(generic)).toContain(`holds no Solana accounts`);
        // The EIP-3009 route sends a Solana network here.
        const evm = await app({ prisma })(`/sign`, {
            network: NETWORK,
            asset: SOLANA.asset,
            domainName: `USD Coin`,
            domainVersion: `2`,
            amountUsd: `0.10`,
            host: `api.example.com`,
            authorization: { from: `0x${`11`.repeat(20)}`, to: `0x${`22`.repeat(20)}`, value: `100000`, validAfter: `1`, validBefore: `2`, nonce: `0x${`33`.repeat(32)}` },
        });
        expect(await errorOf(evm)).toBe(`a Solana payment is a transaction, signed at /wallet/sign-svm`);
    });

    it(`holds a Solana payment to the same rules as a Base one: per-payment ceiling, deny list, day's cap`, async () => {
        const over = fakeWalletStore({ wallets: [solanaWallet({ perPaymentMaxUsd: `0.05` })] });
        expect(await errorOf(await app({ prisma: over.prisma })(`/sign-svm`, signBody(buildSvmTransfer(plan()).transaction)))).toContain(`per-payment ceiling`);
        const denied = fakeWalletStore({ wallets: [solanaWallet({ denyHosts: [`example.com`] })] });
        expect(await errorOf(await app({ prisma: denied.prisma })(`/sign-svm`, signBody(buildSvmTransfer(plan()).transaction)))).toContain(`deny list`);
        const spent = fakeWalletStore({
            wallets: [solanaWallet()],
            payments: [storedPayment({ amountUsd: `4.95`, nonce: `ab`.repeat(32), payTo: MERCHANT, lastValidBlockHeight: 5_000n })],
        });
        const capped = await app({ prisma: spent.prisma })(`/sign-svm`, signBody(buildSvmTransfer(plan()).transaction));
        expect(capped.status).toBe(403);
        expect(await errorOf(capped)).toContain(`daily cap`);
    });

    it(`asks the owner's approval above the unasked ceiling, and takes one whose digest names this recipient as spelled`, async () => {
        const built = buildSvmTransfer(plan());
        const asked = fakeWalletStore({ wallets: [solanaWallet({ unaskedMaxUsd: `0.05` })] });
        const unapproved = await app({ prisma: asked.prisma })(`/sign-svm`, signBody(built.transaction));
        expect(unapproved.status).toBe(428);
        expect(await errorOf(unapproved)).toContain(`approval_required`);
        const approval: StoredApproval = {
            id: `approval-1`,
            userId: `user-1`,
            digest: walletApprovalDigest({ kind: `payment`, network: NETWORK, payTo: MERCHANT, amountUsd: `0.10`, host: `api.example.com` }),
            kind: `payment`,
            network: NETWORK,
            payTo: MERCHANT,
            amountUsd: `0.10`,
            host: `api.example.com`,
            sandboxId: `sbx-1`,
            item: `card-1`,
            method: `session`,
            credentialId: null,
            expiresAt: new Date(NOW.getTime() + 60_000),
            spentAt: null,
            createdAt: NOW,
        };
        // A base58 recipient's case is part of it: an approval of the lowercased address releases nothing.
        const lowered = fakeWalletStore({
            wallets: [solanaWallet({ unaskedMaxUsd: `0.05` })],
            approvals: [{ ...approval, digest: walletApprovalDigest({ kind: `payment`, network: NETWORK, payTo: MERCHANT.toLowerCase(), amountUsd: `0.10`, host: `api.example.com` }) }],
        });
        expect((await app({ prisma: lowered.prisma })(`/sign-svm`, signBody(built.transaction, { approvalId: `approval-1` }))).status).toBe(428);
        const approved = fakeWalletStore({ wallets: [solanaWallet({ unaskedMaxUsd: `0.05` })], approvals: [approval] });
        const response = await app({ prisma: approved.prisma })(`/sign-svm`, signBody(built.transaction, { approvalId: `approval-1` }));
        expect(response.status).toBe(200);
        expect(approved.approvals[0]?.spentAt).toEqual(NOW);
        expect(approved.payments[0]).toMatchObject({ approvalId: `approval-1`, approved: `session` });
    });

    it(`signs nothing while the chain's height cannot be read: the row's expiry would have no bound`, async () => {
        const custody = signingCustody();
        const { prisma, payments } = fakeWalletStore({ wallets: [solanaWallet()] });
        const response = await app({ prisma, custody, chain: fakeChain({ down: true }) })(`/sign-svm`, signBody(buildSvmTransfer(plan()).transaction));
        expect(response.status).toBe(503);
        expect(custody.signSolanaTransaction).not.toHaveBeenCalled();
        expect(payments).toHaveLength(0);
    });

    it(`passes on no signature the provider made over another message or with another key, and frees the row`, async () => {
        const otherKey = signingCustody(keyPair());
        const keyed = fakeWalletStore({ wallets: [solanaWallet()] });
        const response = await app({ prisma: keyed.prisma, custody: otherKey })(`/sign-svm`, signBody(buildSvmTransfer(plan()).transaction));
        expect(response.status).toBe(502);
        expect(keyed.payments).toHaveLength(0);
        const swapped = fakeCustody({ signSolanaTransaction: jest.fn(async () => buildSvmTransfer(plan({ payTo: ATTACKER })).transaction) });
        const messaged = fakeWalletStore({ wallets: [solanaWallet()] });
        expect((await app({ prisma: messaged.prisma, custody: swapped })(`/sign-svm`, signBody(buildSvmTransfer(plan()).transaction))).status).toBe(502);
        expect(messaged.payments).toHaveLength(0);
    });
});

describe(`a Solana wallet's rows, read off the chain`, () => {
    const SIGNATURE = base58Encode(Uint8Array.from({ length: 64 }, (_, index) => index + 3));

    it(`settles a row whose message landed, keeping the transaction's case, and expires one past its height`, async () => {
        const landedHash = `ab`.repeat(32);
        const chain = fakeChain({ landed: new Map([[landedHash, SIGNATURE]]), height: 2_000n });
        const { prisma, payments } = fakeWalletStore({
            wallets: [solanaWallet()],
            payments: [
                storedPayment({ id: `landed`, nonce: landedHash, payTo: MERCHANT, lastValidBlockHeight: 1_500n }),
                storedPayment({ id: `lapsed`, nonce: `cd`.repeat(32), payTo: MERCHANT, lastValidBlockHeight: 1_500n }),
                storedPayment({ id: `open`, nonce: `ef`.repeat(32), payTo: MERCHANT, lastValidBlockHeight: 2_500n }),
            ],
        });
        const answer = WalletPaymentsSchema.parse(await (await app({ prisma, chain })(`/payments`, { network: NETWORK })).json());
        expect(Object.fromEntries(answer.payments.map((row) => [row.id, [row.status, row.transaction]]))).toEqual({
            landed: [`settled`, SIGNATURE],
            lapsed: [`expired`, undefined],
            open: [`signed`, undefined],
        });
        expect(chain.svmPayment).toHaveBeenCalledWith(NETWORK, expect.objectContaining({ payer: OWNER.address, messageHash: landedHash, lastValidBlockHeight: 1_500n }));
        expect(payments.find((row) => row.id === `landed`)?.transaction).toBe(SIGNATURE);
    });

    it(`takes a settle report's Solana signature as it came, and has the chain check it against the message`, async () => {
        const chain = fakeChain();
        const { prisma, payments } = fakeWalletStore({
            wallets: [solanaWallet()],
            payments: [storedPayment({ id: `p1`, nonce: `ab`.repeat(32), payTo: MERCHANT, lastValidBlockHeight: 5_000n })],
        });
        const response = await app({ prisma, chain })(`/settle`, { paymentId: `p1`, seen: `settled`, transaction: SIGNATURE });
        expect(response.status).toBe(200);
        expect(payments[0]?.transaction).toBe(SIGNATURE);
        expect(chain.svmPayment).toHaveBeenCalledWith(NETWORK, expect.objectContaining({ transaction: SIGNATURE }));
        // The chain has not shown it: the row stays signed, holding the cap.
        expect(payments[0]?.status).toBe(`signed`);
    });

    it(`gives an owner a Solana wallet through a provider that holds Solana accounts, and refuses one through a provider without`, async () => {
        const { prisma, wallets } = fakeWalletStore();
        const made = await app({ prisma })(`/ensure`, { network: NETWORK });
        expect(made.status).toBe(200);
        expect(z.object({ address: z.string() }).parse(await made.json()).address).toBe(OWNER.address);
        expect(wallets.map((wallet) => wallet.network)).toEqual([NETWORK]);
        const generic = await app({ prisma, custody: fakeCustody() })(`/ensure`, { network: SOLANA_USDC_NETWORKS[1]!.network });
        expect(generic.status).toBe(400);
    });
});
