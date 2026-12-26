import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import type { PrismaClient, WalletApproval, WalletApprover, WalletCard, WalletCardAccount, WalletPayment, Wallet } from "@intentic/prisma";
import { cosignChallenge, type PasskeyCosign, type PasskeyCosignChallenge } from "@intentic/sandbox-contract/protocol/s2s/passkey-cosign";
import { type WalletApprovalSubject, walletApprovalDigest } from "@intentic/sandbox-contract/protocol/wallet/wallet-approval";
import { base58Encode, decodeSvmBase64, encodeSvmTransaction, toBase64 } from "@intentic/sandbox-contract/protocol/solana/x402-svm";
import type { SvmPaymentQuery, SvmPaymentState, SvmSimulationFailure } from "@intentic/sandbox-contract/protocol/solana/x402-svm-chain";
import { sha256Hex } from "@intentic/sandbox-contract/tunnel-ids";
import { ORPCError } from "@orpc/server";
import { type Logger, pino } from "pino";
import type { Config } from "../config.js";
import type { OrpcContext } from "../context.js";
import { memoryDb, memoryTable } from "../memory-db.testing.js";
import { testConfig } from "../testing.js";
import type { ChainReader } from "./wallet-chain.js";
import type { CustodyGateway } from "./wallet-custody.js";

/* The wallet's suites' common ground: the platform config with the signer on, its rows in memory (memory-db.testing.ts),
 * and fakes of custody, the chain and a passkey. */

export const NOW = new Date(`2026-08-19T12:00:00Z`);
export const ADDRESS = `0x857b06519E91e3A54538791bDbb0E22373e36b66`;
export const PAY_TO = `0x209693Bc6afc0C5328bA36FaF03C514EF312287C`;
export const USDC_BASE = `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`;

export const walletConfig = (wallet: Record<string, string> = { custodyUrl: `https://custody.test`, custodyKey: `ck_test` }): Config => testConfig({ wallet });

export const silentLogger: Logger = pino({ level: `silent` });

export const seededWallet = (over: Partial<Wallet> = {}): Wallet => ({
    id: `wallet-1`,
    userId: `user-1`,
    network: `eip155:8453`,
    address: ADDRESS,
    providerWalletId: `cw-1`,
    perPaymentMaxUsd: `1.00`,
    dailyCapUsd: `5.00`,
    unaskedMaxUsd: `1.00`,
    allowHosts: [],
    denyHosts: [],
    requirePasskey: false,
    createdAt: NOW,
    updatedAt: NOW,
    ...over,
});

export const storedPayment = (over: Partial<WalletPayment> = {}): WalletPayment => ({
    id: `p-seed`,
    walletId: `wallet-1`,
    userId: `user-1`,
    day: `2026-08-19`,
    amountUsd: `0.10`,
    host: `api.example.com`,
    payTo: PAY_TO,
    kind: `x402`,
    status: `signed`,
    nonce: `0x${`01`.repeat(32)}`,
    validBefore: new Date(NOW.getTime() + 60_000),
    lastValidBlockHeight: null,
    transaction: null,
    approvalId: null,
    approved: `unasked`,
    sandboxId: `sbx-1`,
    conversationId: null,
    settledAt: null,
    createdAt: NOW,
    ...over,
});

// The owner's session yes on `subject`, as wallet.approve writes one: good for five more minutes, unspent.
export const approvalOf = (subject: Exclude<WalletApprovalSubject, { kind: `pin` }>, over: Partial<WalletApproval> = {}): WalletApproval => ({
    id: `approval-1`,
    userId: `user-1`,
    digest: walletApprovalDigest(subject),
    kind: subject.kind,
    network: null,
    payTo: null,
    amountUsd: null,
    host: null,
    rail: null,
    amountMinor: null,
    currency: null,
    sandboxId: `sbx-1`,
    item: `offer-1`,
    method: `session`,
    credentialId: null,
    expiresAt: new Date(NOW.getTime() + 5 * 60_000),
    spentAt: null,
    createdAt: NOW,
    ...over,
});

export const pinned = (passkey: SoftPasskey): WalletApprover => ({
    id: passkey.credentialId,
    userId: `user-1`,
    credentialId: passkey.credentialId,
    publicKey: passkey.publicKey,
    rpId: `app.test`,
    label: null,
    createdAt: NOW,
});

export interface WalletSeed {
    wallets?: Wallet[];
    payments?: WalletPayment[];
    approvals?: WalletApproval[];
    approvers?: WalletApprover[];
    sandboxes?: { id: string; ownerId: string; tokenDigest: string }[];
    cards?: WalletCard[];
    accounts?: WalletCardAccount[];
}

// user-1's two sandboxes, whose connect tokens are `tok` and `tok-2`.
const SANDBOXES = [
    { id: `sbx-1`, ownerId: `user-1`, tokenDigest: sha256Hex(`tok`) },
    { id: `sbx-2`, ownerId: `user-1`, tokenDigest: sha256Hex(`tok-2`) },
];

export const walletRows = ({ wallets = [], payments = [], approvals = [], approvers = [], sandboxes = SANDBOXES, cards = [], accounts = [] }: WalletSeed = {}) => {
    const made = () => ({ id: crypto.randomUUID(), createdAt: NOW });
    const { db, prisma } = memoryDb({
        sandbox: memoryTable(sandboxes),
        wallet: memoryTable(wallets, { uniques: [[`userId`, `network`]], defaults: () => ({ ...seededWallet(), ...made() }) }),
        walletPayment: memoryTable(payments, {
            uniques: [[`walletId`, `nonce`], [`approvalId`]],
            defaults: () => ({ ...made(), transaction: null, settledAt: null }),
            relations: { wallet: (row) => wallets.find(({ id }) => id === row.walletId) },
        }),
        walletApproval: memoryTable(approvals, { defaults: () => ({ ...made(), spentAt: null }) }),
        walletApprover: memoryTable(approvers, { uniques: [[`userId`, `credentialId`]], defaults: made }),
        walletCard: memoryTable(cards, {
            uniques: [[`userId`, `purchaseId`], [`approvalId`], [`providerId`]],
            defaults: () => ({
                ...made(),
                providerId: null,
                last4: null,
                brand: null,
                expMonth: null,
                expYear: null,
                authorizedMinor: 0,
                verificationAuths: 0,
                spentMinor: null,
                merchantName: null,
                transactionIds: [],
                approvalUrl: null,
                reason: null,
                usedAt: null,
                railCanceledAt: null,
            }),
        }),
        walletCardAccount: memoryTable(accounts, {
            uniques: [[`userId`]],
            defaults: () => ({ ...made(), stripeCardholderId: null, linkAccessToken: null, linkRefreshToken: null, linkTokenExpiresAt: null, linkEmail: null }),
        }),
    });
    return { db, prisma, wallets, payments, approvals, approvers, cards, accounts };
};

// The owner over their session, on `config`.
export const ownerContext = (prisma: PrismaClient, config: Config, over: Partial<OrpcContext> = {}): OrpcContext =>
    // SAFETY: the wallet's handlers read prisma, config, user, logger and headers and nothing else of the context.
    ({
        prisma,
        config,
        user: { id: `user-1`, email: `owner@example.test`, name: `Owner`, image: null, emailVerified: true },
        logger: silentLogger,
        headers: new Headers({ "cf-connecting-ip": `203.0.113.7`, "user-agent": `Mozilla/5.0 (test)` }),
        ...over,
    }) as never;

// What an owner's route refused with; a call that answered fails the test.
export const refusal = async (promise: Promise<unknown>): Promise<{ code: string; message: string }> => {
    const error = await promise.then(
        (answer) => new Error(`answered ${JSON.stringify(answer)}`),
        (thrown: Error) => thrown,
    );
    if (!(error instanceof ORPCError)) {
        throw error;
    }
    return { code: error.code, message: error.message };
};

export const fakeCustody = (over: Partial<CustodyGateway> = {}): CustodyGateway => ({
    provider: `generic`,
    wallet: jest.fn(async () => ({ id: `cw-1`, address: ADDRESS })),
    signTypedData: jest.fn(async () => `0x${`ab`.repeat(65)}`),
    ...over,
});

// A Solana account: its Ed25519 key, which the fake custody provider holds.
export const solanaAccount = () => {
    // allow(crypto-primitives): a Solana account is an Ed25519 key
    const { publicKey, privateKey } = generateKeyPairSync(`ed25519`);
    const { x = `` } = publicKey.export({ format: `jwk` });
    return { address: base58Encode(Buffer.from(x, `base64url`)), key: privateKey };
};

// `transaction` signed as CDP signs one: by `key`, in the slot of `address`, the other slots left empty.
export const solanaSigned = ({ address, key }: ReturnType<typeof solanaAccount>, transaction: string): string => {
    const { messageBytes, message } = decodeSvmBase64(transaction);
    const slot = message.accounts.indexOf(address);
    // allow(crypto-primitives): the fake provider's Ed25519 signature, as a Solana signer makes it
    const signature = new Uint8Array(sign(null, messageBytes, key));
    const signatures = message.accounts.slice(0, message.header.requiredSignatures).map((_, index) => (index === slot ? signature : new Uint8Array(64)));
    return toBase64(encodeSvmTransaction(signatures, messageBytes));
};

// The blockhash the fake chain hands a withdrawal to build on.
export const FAKE_BLOCKHASH = base58Encode(Uint8Array.from({ length: 32 }, (_, index) => index + 40));

// A chain whose used nonces and balances the suite sets; `down` makes every read throw, an RPC outage. On Solana,
// `landed` maps a payment's message hash to the transaction it landed as, `height` is the chain's block height, and a
// payment whose last valid height is below it and that did not land has lapsed.
export interface FakeChainState {
    used?: Set<string>;
    balance?: bigint;
    down?: boolean;
    landed?: Map<string, string>;
    height?: bigint;
    // (2026-12-21) A Solana withdrawal: why a trial run fails (none: it runs), and why a send is refused (none: it is
    // taken, and lands where `landed` says).
    simulation?: SvmSimulationFailure;
    sendRefused?: string;
}

export const fakeChain = (
    state: FakeChainState = {},
): ChainReader & { readonly used: Set<string>; readonly landed: Map<string, string>; readonly sent: string[] } => {
    const used = state.used ?? new Set<string>();
    const landed = state.landed ?? new Map<string, string>();
    const height = (): bigint => state.height ?? 1_000n;
    const fail = (): never => {
        throw new Error(`the chain's RPC answered 503`);
    };
    const sent: string[] = [];
    return {
        used,
        landed,
        sent,
        authorizationUsed: jest.fn(async (_network: string, _authorizer: string, nonce: string) => (state.down === true ? fail() : used.has(nonce))),
        balance: jest.fn(async () => (state.down === true ? fail() : (state.balance ?? 0n))),
        svmPayment: jest.fn(async (_network: string, query: SvmPaymentQuery): Promise<SvmPaymentState> => {
            if (state.down === true) {
                return fail();
            }
            const transaction = landed.get(query.messageHash);
            if (transaction !== undefined) {
                return { state: `settled`, transaction };
            }
            return height() > query.lastValidBlockHeight ? { state: `lapsed` } : { state: `open` };
        }),
        svmLandingHeight: jest.fn(async () => (state.down === true ? fail() : height() + 300n)),
        svmBlockhash: jest.fn(async () => (state.down === true ? fail() : { blockhash: FAKE_BLOCKHASH, lastValidBlockHeight: height() + 150n })),
        svmSimulate: jest.fn(async () => (state.down === true ? fail() : state.simulation)),
        svmSend: jest.fn(async (_network: string, transaction: string) => {
            if (state.sendRefused !== undefined) {
                throw new Error(state.sendRefused);
            }
            sent.push(transaction);
            const [feePayerSignature] = decodeSvmBase64(transaction).signatures;
            return base58Encode(feePayerSignature ?? new Uint8Array(64));
        }),
    };
};

/* A passkey in software, as a browser's authenticator would answer a WebAuthn get: authenticator data scoped to the rpId
 * with the person present and verified, client data over the co-signature's challenge, an ES256 signature in DER. */
export interface SoftPasskey {
    readonly credentialId: string;
    readonly publicKey: PasskeyCosign["publicKey"];
    readonly cosign: (challenge: PasskeyCosignChallenge, rpId?: string) => PasskeyCosign;
}

export const softPasskey = (): SoftPasskey => {
    // allow(crypto-primitives): a stand-in for a WebAuthn authenticator, whose ES256 (COSE -7) the passkey fixes
    const { publicKey, privateKey } = generateKeyPairSync(`ec`, { namedCurve: `P-256` });
    const { kty = ``, crv = ``, x = ``, y = `` } = publicKey.export({ format: `jwk` });
    const credentialId = randomBytes(16).toString(`base64url`);
    const key: PasskeyCosign["publicKey"] = { alg: -7, jwk: { kty, crv, x, y } };
    const sha = (bytes: Buffer): Buffer => createHash(`sha256`).update(bytes).digest();
    return {
        credentialId,
        publicKey: key,
        cosign: (challenge, rpId = `app.test`) => {
            const authenticatorData = Buffer.concat([sha(Buffer.from(rpId)), Buffer.from([0x05]), Buffer.alloc(4)]);
            const clientDataJSON = Buffer.from(JSON.stringify({ type: `webauthn.get`, challenge: cosignChallenge(challenge), origin: `https://${rpId}` }));
            // allow(crypto-primitives): the authenticator's ES256 signature, as WebAuthn sends it (DER)
            const signature = sign(`sha256`, Buffer.concat([authenticatorData, sha(clientDataJSON)]), privateKey);
            return {
                v: 1,
                challenge,
                credentialId,
                publicKey: key,
                rpId,
                authenticatorData: authenticatorData.toString(`base64url`),
                clientDataJSON: clientDataJSON.toString(`base64url`),
                signature: signature.toString(`base64url`),
            };
        },
    };
};
