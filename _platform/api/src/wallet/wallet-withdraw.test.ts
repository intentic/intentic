import { generateKeyPairSync, sign } from "node:crypto";
import type { PrismaClient } from "@intentic/prisma";
import { buildSvmWithdrawal } from "@intentic/sandbox-contract/protocol/solana/svm-withdraw";
import {
    associatedTokenAddress,
    base58Encode,
    decodeSvmBase64,
    encodeSvmTransaction,
    svmSignedBy,
    toBase64,
} from "@intentic/sandbox-contract/protocol/solana/x402-svm";
import { walletApprovalDigest } from "@intentic/sandbox-contract/protocol/wallet/wallet-approval";
import { SOLANA_USDC_NETWORKS, solanaUsdcNetworkOf } from "@intentic/sandbox-contract/x402";
import { call, ORPCError } from "@orpc/server";
import type { OrpcContext } from "../context.js";
import type { ChainReader } from "./wallet-chain.js";
import type { CustodyGateway } from "./wallet-custody.js";
import { walletRoutes } from "./wallet.orpc.js";
import { FAKE_BLOCKHASH, fakeChain, fakeCustody, fakeWalletStore, NOW, seededWallet, silentLogger, type StoredApproval, walletConfig } from "./wallet.testing.js";

/* A SOLANA WALLET'S BALANCE GOES BACK TO ITS OWNER (2026-12-21): the only way out for USDC on Solana, and what lets an
 * account holding it be deleted. Pins that the owner's approval of exactly this withdrawal releases one transfer of
 * exactly that amount to exactly that address, with the platform's relayer paying, and that every other address, amount
 * or approval is refused before anything is signed. */

const NETWORK = `solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp` as const;
const SOLANA = solanaUsdcNetworkOf(NETWORK)!;

const keyPair = () => {
    // allow(crypto-primitives): a Solana account is an Ed25519 key, which the fake custody provider holds
    const { publicKey, privateKey } = generateKeyPairSync(`ed25519`);
    const { x = `` } = publicKey.export({ format: `jwk` });
    return { address: base58Encode(Buffer.from(x, `base64url`)), key: privateKey };
};

const MEMBER = keyPair();
const RELAYER = keyPair();
const OWN = keyPair().address;
const ELSEWHERE = keyPair().address;

const user = { id: `user-1`, email: `owner@example.test`, name: `Owner`, image: null, emailVerified: true };
const context = (prisma: PrismaClient): OrpcContext =>
    // SAFETY: the wallet's handlers read prisma, config, user and logger and nothing else of the context.
    ({ prisma, config: walletConfig(), user, logger: silentLogger }) as never;

const routes = (custody: CustodyGateway, chain: ChainReader) => walletRoutes({ custody, chain, now: () => NOW });

// CDP as the platform uses it: each account signs exactly what it is handed, in its own slot, and the relayer is there.
const cdp = (over: Partial<CustodyGateway> = {}): CustodyGateway =>
    fakeCustody({
        provider: `cdp`,
        signSolanaTransaction: jest.fn(async (walletId: string, _network: string, transaction: string) => {
            const signer = [MEMBER, RELAYER].find((account) => account.address === walletId);
            if (signer === undefined) {
                throw new Error(`no account ${walletId}`);
            }
            const { messageBytes, message } = decodeSvmBase64(transaction);
            const slot = message.accounts.indexOf(signer.address);
            // allow(crypto-primitives): the fake provider's Ed25519 signature, as a Solana signer makes it
            const signature = new Uint8Array(sign(null, messageBytes, signer.key));
            return toBase64(encodeSvmTransaction([0, 1].map((index) => (index === slot ? signature : new Uint8Array(64))), messageBytes));
        }),
        solanaFeePayer: jest.fn(async () => RELAYER.address),
        ...over,
    });

const approvalOf = (over: Partial<StoredApproval> = {}): StoredApproval => ({
    id: `approval-w`,
    userId: `user-1`,
    digest: walletApprovalDigest({ kind: `withdraw`, network: NETWORK, to: OWN, amountUsd: `3.00` }),
    kind: `withdraw`,
    network: NETWORK,
    payTo: OWN,
    amountUsd: `3.00`,
    host: null,
    sandboxId: `platform`,
    item: `form-1`,
    method: `session`,
    credentialId: null,
    expiresAt: new Date(NOW.getTime() + 60_000),
    spentAt: null,
    createdAt: NOW,
    ...over,
});

// A $1 daily cap the $3 withdrawal would pass were it an agent's payment.
const store = (approvals: StoredApproval[] = [approvalOf()]) =>
    fakeWalletStore({ wallets: [seededWallet({ network: NETWORK, address: MEMBER.address, providerWalletId: MEMBER.address, dailyCapUsd: `1.00` })], approvals });

const request = { network: NETWORK, to: OWN, amountUsd: `3`, approvalId: `approval-w` };

const refusal = async (promise: Promise<unknown>): Promise<{ code: string; message: string }> => {
    const error = await promise.then(
        () => undefined,
        (thrown: Error) => thrown,
    );
    expect(error).toBeInstanceOf(ORPCError);
    return { code: error instanceof ORPCError ? error.code : ``, message: error?.message ?? `` };
};

describe(`withdrawing from a Solana wallet`, () => {
    it(`sends one transfer of the approved amount to the approved address, the relayer paying, and records a withdraw row`, async () => {
        const custody = cdp();
        const chain = fakeChain({ balance: 10_000_000n });
        const { prisma, payments, approvals } = store();
        const row = await call(routes(custody, chain).withdraw, request, { context: context(prisma) });

        const expected = buildSvmWithdrawal({ feePayer: RELAYER.address, owner: MEMBER.address, to: OWN, mint: SOLANA.asset, decimals: 6, amount: 3_000_000n, blockhash: FAKE_BLOCKHASH });
        const [wire] = chain.sent;
        if (wire === undefined) {
            throw new Error(`the withdrawal was sent`);
        }
        const sent = decodeSvmBase64(wire);
        // Exactly the transaction the platform built and tried, both keys' signatures over it, the relayer's first.
        expect(sent.messageBytes).toEqual(expected.messageBytes);
        expect(svmSignedBy(sent, RELAYER.address)).toBe(true);
        expect(svmSignedBy(sent, MEMBER.address)).toBe(true);
        expect(sent.message.accounts.slice(0, 5)).toEqual([
            RELAYER.address,
            MEMBER.address,
            associatedTokenAddress(MEMBER.address, SOLANA.asset),
            associatedTokenAddress(OWN, SOLANA.asset),
            OWN,
        ]);
        expect(chain.svmSimulate).toHaveBeenCalledWith(NETWORK, expected.transaction);

        const id = base58Encode(sent.signatures[0] ?? new Uint8Array(64));
        expect(row).toMatchObject({ kind: `withdraw`, amountUsd: `3.00`, payTo: OWN, host: ``, status: `signed`, approved: `session`, transaction: id });
        expect(payments[0]).toMatchObject({ approvalId: `approval-w`, kind: `withdraw`, nonce: expected.messageHash, lastValidBlockHeight: 1_150n });
        expect(approvals[0]?.spentAt).toEqual(NOW);
        expect(custody.signSolanaTransaction).toHaveBeenNthCalledWith(1, MEMBER.address, NETWORK, expected.transaction, row.id);
        expect(custody.signSolanaTransaction).toHaveBeenNthCalledWith(2, RELAYER.address, NETWORK, expected.transaction, `${row.id}:fee-payer`);

        // The chain settles it as it does any Solana row: by its message, landed.
        chain.landed.set(expected.messageHash, id);
        const history = await call(routes(custody, chain).history, { network: NETWORK }, { context: context(prisma) });
        expect(history.payments).toEqual([expect.objectContaining({ id: row.id, kind: `withdraw`, status: `settled`, transaction: id })]);
    });

    it(`is released by the approval the owner gives on the platform for exactly it`, async () => {
        const chain = fakeChain({ balance: 10_000_000n });
        const { prisma } = store([]);
        const subject = { kind: `withdraw` as const, network: NETWORK, to: OWN, amountUsd: `3.00` };
        const { approvalId } = await call(routes(cdp(), chain).approve, { sandboxId: `platform`, item: `form-1`, subject }, { context: context(prisma) });
        const row = await call(routes(cdp(), chain).withdraw, { ...request, approvalId }, { context: context(prisma) });
        expect(row).toMatchObject({ kind: `withdraw`, payTo: OWN, approved: `session` });
        expect(chain.sent).toHaveLength(1);
    });

    it.each([
        [`no approval of it`, []],
        [`an approval of another amount`, [approvalOf({ digest: walletApprovalDigest({ kind: `withdraw`, network: NETWORK, to: OWN, amountUsd: `30.00` }) })]],
        [`an approval of another address`, [approvalOf({ digest: walletApprovalDigest({ kind: `withdraw`, network: NETWORK, to: ELSEWHERE, amountUsd: `3.00` }) })]],
        [`an approval of the same on another network`, [approvalOf({ digest: walletApprovalDigest({ kind: `withdraw`, network: SOLANA_USDC_NETWORKS[1]!.network, to: OWN, amountUsd: `3.00` }) })]],
        [`a payment's approval`, [approvalOf({ kind: `payment` })]],
    ])(`refuses a withdrawal under %s, and signs and sends nothing`, async (_label, approvals) => {
        const custody = cdp();
        const chain = fakeChain({ balance: 10_000_000n });
        const { prisma, payments } = store(approvals);
        expect((await refusal(call(routes(custody, chain).withdraw, request, { context: context(prisma) }))).code).toBe(`FORBIDDEN`);
        expect(custody.signSolanaTransaction).not.toHaveBeenCalled();
        expect(chain.sent).toEqual([]);
        expect(payments).toHaveLength(0);
    });

    it.each([
        [`an EVM address`, `0x1111111111111111111111111111111111111111`, `not a Solana address`],
        [`the wallet itself`, MEMBER.address, `the wallet's own address`],
        [`the wallet's own USDC account`, associatedTokenAddress(MEMBER.address, SOLANA.asset), `the wallet's own USDC account`],
        [`another token account`, associatedTokenAddress(OWN, SOLANA.asset), `not a wallet's`],
        [`the platform's relayer`, RELAYER.address, `the platform's own Solana relayer`],
    ])(`refuses %s as the destination, before any approval is spent`, async (_label, to, says) => {
        const custody = cdp();
        const { prisma, approvals } = store([approvalOf({ digest: walletApprovalDigest({ kind: `withdraw`, network: NETWORK, to, amountUsd: `3.00` }) })]);
        const refused = await refusal(call(routes(custody, fakeChain({ balance: 10_000_000n })).withdraw, { ...request, to }, { context: context(prisma) }));
        expect(refused.code).toBe(`BAD_REQUEST`);
        expect(refused.message).toContain(says);
        expect(custody.signSolanaTransaction).not.toHaveBeenCalled();
        expect(approvals[0]?.spentAt).toBeNull();
    });

    it(`refuses clearly where the platform has no Solana relayer, or no Solana accounts at all`, async () => {
        const { prisma } = store();
        for (const custody of [cdp({ solanaFeePayer: undefined }), fakeCustody()]) {
            const refused = await refusal(call(routes(custody, fakeChain({ balance: 10_000_000n })).withdraw, request, { context: context(prisma) }));
            expect(refused.code).toBe(`PRECONDITION_FAILED`);
            expect(refused.message).toContain(`CDP_SOLANA_RELAYER_NAME`);
        }
    });

    it(`refuses more than the wallet holds, and a chain it cannot read`, async () => {
        const { prisma } = store();
        expect((await refusal(call(routes(cdp(), fakeChain({ balance: 2_000_000n })).withdraw, request, { context: context(prisma) }))).code).toBe(`BAD_REQUEST`);
        expect((await refusal(call(routes(cdp(), fakeChain({ down: true })).withdraw, request, { context: context(prisma) }))).code).toBe(`SERVICE_UNAVAILABLE`);
    });

    it(`refuses a withdrawal the chain would refuse when tried, before it is signed: the relayer's SOL is the operator's to fix`, async () => {
        const poor = fakeChain({ balance: 10_000_000n, simulation: { error: `"InvalidAccountForFee"`, log: undefined, feePayer: true } });
        const { prisma, approvals, payments } = store();
        const custody = cdp();
        const refused = await refusal(call(routes(custody, poor).withdraw, request, { context: context(prisma) }));
        expect(refused).toEqual({ code: `PRECONDITION_FAILED`, message: expect.stringContaining(RELAYER.address) });

        const short = fakeChain({
            balance: 10_000_000n,
            simulation: { error: `{"InstructionError":[3,{"Custom":1}]}`, log: `Program log: Error: insufficient funds`, feePayer: false },
        });
        const second = await refusal(call(routes(custody, short).withdraw, request, { context: context(prisma) }));
        expect(second).toEqual({ code: `BAD_REQUEST`, message: expect.stringContaining(`insufficient funds`) });
        expect(custody.signSolanaTransaction).not.toHaveBeenCalled();
        expect(approvals[0]?.spentAt).toBeNull();
        expect(payments).toHaveLength(0);
    });

    it(`gives the approval back where either signature is missing or signs something else, and sends nothing`, async () => {
        const relayerDown = cdp();
        const signs = relayerDown.signSolanaTransaction;
        const failing = cdp({
            signSolanaTransaction: jest.fn(async (walletId: string, network: string, transaction: string, key?: string) => {
                if (walletId === RELAYER.address) {
                    throw new Error(`relayer account is locked`);
                }
                return (await signs?.(walletId, network, transaction, key)) ?? ``;
            }),
        });
        const other = buildSvmWithdrawal({ feePayer: RELAYER.address, owner: MEMBER.address, to: ELSEWHERE, mint: SOLANA.asset, decimals: 6, amount: 3_000_000n, blockhash: FAKE_BLOCKHASH });
        const swapping = cdp({ signSolanaTransaction: jest.fn(async (walletId: string, network: string) => (await signs?.(walletId, network, other.transaction)) ?? ``) });
        for (const [custody, says] of [
            [failing, `relayer account is locked`],
            [swapping, `does not sign the built withdrawal`],
        ] as const) {
            const chain = fakeChain({ balance: 10_000_000n });
            const { prisma, payments, approvals } = store();
            const refused = await refusal(call(routes(custody, chain).withdraw, request, { context: context(prisma) }));
            expect(refused).toEqual({ code: `BAD_GATEWAY`, message: expect.stringContaining(says) });
            expect(payments).toHaveLength(0);
            expect(approvals[0]?.spentAt).toBeNull();
            expect(chain.sent).toEqual([]);
        }
    });

    it(`leaves a signed transfer the RPC would not take as \`signed\`, for the chain to settle or expire`, async () => {
        const chain = fakeChain({ balance: 10_000_000n, sendRefused: `Transaction simulation failed: Blockhash not found` });
        const { prisma, payments, approvals } = store();
        const refused = await refusal(call(routes(cdp(), chain).withdraw, request, { context: context(prisma) }));
        expect(refused).toEqual({ code: `BAD_GATEWAY`, message: expect.stringContaining(`Blockhash not found`) });
        expect(payments[0]).toMatchObject({ status: `signed`, transaction: null, kind: `withdraw` });
        expect(approvals[0]?.spentAt).toEqual(NOW);
    });
});
