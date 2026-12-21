import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import type { PrismaClient } from "@intentic/prisma";
import { cosignChallenge, type PasskeyCosign, type PasskeyCosignChallenge } from "@intentic/sandbox-contract/protocol/s2s/passkey-cosign";
import type { Logger } from "pino";
import { type Config, configSchema } from "../config.js";
import { base58Encode, decodeSvmBase64 } from "@intentic/sandbox-contract/protocol/solana/x402-svm";
import type { SvmPaymentQuery, SvmPaymentState, SvmSimulationFailure } from "@intentic/sandbox-contract/protocol/solana/x402-svm-chain";
import type { ChainReader } from "./wallet-chain.js";
import type { CustodyGateway } from "./wallet-custody.js";

/* The wallet's suites' common ground: the platform config with the signer on, an in-memory store answering exactly the
 * Prisma calls the wallet makes (wallet, payments, approvals, approvers, sandboxes), and fakes of custody and the chain.
 * `$transaction` runs its callback against the same store, since the cap check and the row write happening together is
 * a property the suites test. */

export const NOW = new Date(`2026-08-19T12:00:00Z`);
export const ADDRESS = `0x857b06519E91e3A54538791bDbb0E22373e36b66`;
export const PAY_TO = `0x209693Bc6afc0C5328bA36FaF03C514EF312287C`;
export const USDC_BASE = `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`;

export const walletConfig = (wallet: Record<string, string> = { custodyUrl: `https://custody.test`, custodyKey: `ck_test` }): Config =>
    configSchema.parse({
        database: { url: `postgres://x`, poolMax: 10 },
        betterAuth: { secret: `s` },
        secrets: { key: `` },
        webOrigin: `https://app.test`,
        google: { clientId: ``, clientSecret: `` },
        email: { apiKey: ``, from: `` },
        intenticCloudflare: { apiToken: ``, zone: `intentic.dev`, reapDryRun: `true` },
        ingress: { url: `https://ingress.sbx.test`, signingKey: `k`, zone: `sbx.test` },
        trial: { keys: ``, baseUrl: `https://upstream.test/v1beta/openai`, models: ``, dailyMessages: 2 },
        wallet,
        api: { url: `http://localhost:6480`, port: 6480, host: `127.0.0.1`, httpsKey: ``, httpsCert: `` },
        log: { level: `silent`, pretty: `false` },
    });

const digestOf = (token: string): string => createHash(`sha256`).update(token).digest(`hex`);

export const silentLogger: Logger =
    // SAFETY: the wallet's routes and catch-up log through these five methods and nothing else.
    { child: () => silentLogger, info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } as never;

export interface StoredWallet {
    id: string;
    userId: string;
    network: string;
    address: string;
    providerWalletId: string;
    perPaymentMaxUsd: string;
    dailyCapUsd: string;
    unaskedMaxUsd: string;
    allowHosts: string[];
    denyHosts: string[];
    requirePasskey: boolean;
}

export interface StoredPayment {
    id: string;
    walletId: string;
    userId: string;
    day: string;
    amountUsd: string;
    host: string;
    payTo: string;
    kind: string;
    status: string;
    nonce: string | null;
    validBefore: Date;
    lastValidBlockHeight: bigint | null;
    transaction: string | null;
    approvalId: string | null;
    approved: string;
    sandboxId: string | null;
    conversationId: string | null;
    settledAt: Date | null;
    createdAt: Date;
}

export interface StoredApproval {
    id: string;
    userId: string;
    digest: string;
    kind: string;
    // Null on a card purchase's approval (2026-12-21), which names a rail, an amount in minor units and a currency.
    network: string | null;
    payTo: string | null;
    amountUsd: string | null;
    host: string | null;
    rail?: string | null;
    amountMinor?: number | null;
    currency?: string | null;
    sandboxId: string;
    item: string;
    method: string;
    credentialId: string | null;
    expiresAt: Date;
    spentAt: Date | null;
    createdAt: Date;
}

export interface StoredApprover {
    userId: string;
    credentialId: string;
    publicKey: { alg: number; jwk: Record<string, string> };
    rpId: string;
    label: string | null;
    createdAt: Date;
}

export interface StoredSandbox {
    id: string;
    ownerId: string;
    tokenDigest: string;
}

export interface WalletSeed {
    wallets?: StoredWallet[];
    payments?: StoredPayment[];
    approvals?: StoredApproval[];
    approvers?: StoredApprover[];
    sandboxes?: StoredSandbox[];
}

export const seededWallet = (over: Partial<StoredWallet> = {}): StoredWallet => ({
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
    ...over,
});

export const storedPayment = (over: Partial<StoredPayment> = {}): StoredPayment => ({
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

// A filter value as the wallet's queries write one: a scalar, a set, "not null", or "before".
type Filter = string | boolean | null | { in: string[] } | { not: null } | { lt: Date };

const isSet = (filter: Filter): filter is { in: string[] } => typeof filter === `object` && filter !== null && `in` in filter;
const isNotNull = (filter: Filter): filter is { not: null } => typeof filter === `object` && filter !== null && `not` in filter;
const isBefore = (filter: Filter): filter is { lt: Date } => typeof filter === `object` && filter !== null && `lt` in filter;

// Whether a row's field passes one filter; an undefined filter is Prisma's "no filter".
const passes = (value: string | boolean | Date | null, filter: Filter | undefined): boolean => {
    if (filter === undefined) {
        return true;
    }
    if (isSet(filter)) {
        return filter.in.includes(String(value));
    }
    if (isNotNull(filter)) {
        return value !== null;
    }
    if (isBefore(filter)) {
        return value instanceof Date && value.getTime() < filter.lt.getTime();
    }
    return value === filter;
};

type Row = StoredPayment | StoredApproval | StoredWallet | StoredApprover | StoredSandbox;
const rowMatches = (row: Row, where: Record<string, Filter | undefined>): boolean =>
    Object.entries(where).every(([key, filter]) => passes(Object.getOwnPropertyDescriptor(row, key)?.value ?? null, filter));

let counter = 0;
const nextId = (prefix: string): string => `${prefix}-${(counter += 1)}`;

export const fakeWalletStore = (seed: WalletSeed = {}) => {
    const wallets = seed.wallets ?? [];
    const payments = seed.payments ?? [];
    const approvals = seed.approvals ?? [];
    const approvers = seed.approvers ?? [];
    const sandboxes = seed.sandboxes ?? [{ id: `sbx-1`, ownerId: `user-1`, tokenDigest: digestOf(`tok`) }];
    const withWallet = (row: StoredPayment) => {
        const wallet = wallets.find((candidate) => candidate.id === row.walletId);
        return { ...row, wallet: { network: wallet?.network ?? ``, address: wallet?.address ?? `` } };
    };
    const walletDelegate = {
        findUnique: jest.fn(async ({ where }: { where: { userId_network: { userId: string; network: string } } }) => {
            const key = where.userId_network;
            return wallets.find((row) => row.userId === key.userId && row.network === key.network) ?? null;
        }),
        findUniqueOrThrow: jest.fn(async ({ where }: { where: { userId_network: { userId: string; network: string } } }) => {
            const key = where.userId_network;
            const row = wallets.find((candidate) => candidate.userId === key.userId && candidate.network === key.network);
            if (row === undefined) {
                throw new Error(`no wallet`);
            }
            return row;
        }),
        // The schema's own defaults, as Postgres would fill them.
        create: jest.fn(async ({ data }: { data: { userId: string; network: string; address: string; providerWalletId: string } }) => {
            const row = seededWallet({ id: nextId(`wallet`), ...data });
            wallets.push(row);
            return row;
        }),
        update: jest.fn(async ({ where, data }: { where: { id: string }; data: Partial<StoredWallet> }) => {
            const row = wallets.find((candidate) => candidate.id === where.id);
            if (row === undefined) {
                throw new Error(`no wallet ${where.id}`);
            }
            for (const [key, value] of Object.entries(data)) {
                if (value !== undefined) {
                    Object.assign(row, { [key]: value });
                }
            }
            return row;
        }),
        count: jest.fn(async ({ where }: { where: Partial<Record<keyof StoredWallet, Filter>> }) => wallets.filter((row) => rowMatches(row, where)).length),
        findMany: jest.fn(async ({ where }: { where: Partial<Record<keyof StoredWallet, Filter>> }) => wallets.filter((row) => rowMatches(row, where))),
    };
    const paymentDelegate = {
        findUnique: jest.fn(async ({ where }: { where: { walletId_nonce: { walletId: string; nonce: string } } }) => {
            const key = where.walletId_nonce;
            const row = payments.find((candidate) => candidate.walletId === key.walletId && candidate.nonce === key.nonce);
            return row === undefined ? null : withWallet(row);
        }),
        findUniqueOrThrow: jest.fn(async ({ where }: { where: { id: string } }) => {
            const row = payments.find((candidate) => candidate.id === where.id);
            if (row === undefined) {
                throw new Error(`no payment ${where.id}`);
            }
            return withWallet(row);
        }),
        findFirst: jest.fn(async ({ where }: { where: Partial<Record<keyof StoredPayment, Filter>> }) => {
            const row = payments.find((candidate) => rowMatches(candidate, where));
            return row === undefined ? null : withWallet(row);
        }),
        findMany: jest.fn(
            async ({
                where,
                orderBy,
                take,
            }: {
                where: Partial<Record<keyof StoredPayment, Filter>>;
                orderBy?: { createdAt?: `desc`; validBefore?: `asc` };
                take?: number;
            }) => {
                const found = payments.filter((row) => rowMatches(row, where)).map(withWallet);
                if (orderBy?.createdAt === `desc`) {
                    found.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
                }
                if (orderBy?.validBefore === `asc`) {
                    found.sort((a, b) => a.validBefore.getTime() - b.validBefore.getTime());
                }
                return found.slice(0, take ?? found.length);
            },
        ),
        create: jest.fn(async ({ data }: { data: Omit<StoredPayment, `id` | `transaction` | `settledAt` | `createdAt`> }) => {
            const row: StoredPayment = { id: nextId(`pay`), transaction: null, settledAt: null, createdAt: NOW, ...data };
            payments.push(row);
            return { id: row.id };
        }),
        delete: jest.fn(async ({ where }: { where: { id: string } }) => {
            const index = payments.findIndex((row) => row.id === where.id);
            if (index >= 0) {
                payments.splice(index, 1);
            }
            return {};
        }),
        update: jest.fn(async ({ where, data }: { where: { id: string }; data: Partial<StoredPayment> }) => {
            const row = payments.find((candidate) => candidate.id === where.id);
            if (row === undefined) {
                throw new Error(`no payment ${where.id}`);
            }
            Object.assign(row, data);
            return row;
        }),
        updateMany: jest.fn(async ({ where, data }: { where: Partial<Record<keyof StoredPayment, Filter>>; data: Partial<StoredPayment> }) => {
            const hit = payments.filter((row) => rowMatches(row, where));
            for (const row of hit) {
                Object.assign(row, data);
            }
            return { count: hit.length };
        }),
    };
    const approvalDelegate = {
        findFirst: jest.fn(async ({ where }: { where: Partial<Record<keyof StoredApproval, Filter>> }) => approvals.find((row) => rowMatches(row, where)) ?? null),
        create: jest.fn(async ({ data }: { data: Omit<StoredApproval, `id` | `spentAt` | `createdAt`> }) => {
            const row: StoredApproval = { id: nextId(`approval`), spentAt: null, createdAt: NOW, ...data };
            approvals.push(row);
            return row;
        }),
        update: jest.fn(async ({ where, data }: { where: { id: string }; data: Partial<StoredApproval> }) => {
            const row = approvals.find((candidate) => candidate.id === where.id);
            if (row === undefined) {
                throw new Error(`no approval ${where.id}`);
            }
            Object.assign(row, data);
            return row;
        }),
    };
    const approverDelegate = {
        findMany: jest.fn(async ({ where }: { where: { userId: string } }) => approvers.filter((row) => row.userId === where.userId)),
        findUnique: jest.fn(
            async ({ where }: { where: { userId_credentialId: { userId: string; credentialId: string } } }) =>
                approvers.find((row) => row.userId === where.userId_credentialId.userId && row.credentialId === where.userId_credentialId.credentialId) ?? null,
        ),
        count: jest.fn(async ({ where }: { where: { userId: string } }) => approvers.filter((row) => row.userId === where.userId).length),
        upsert: jest.fn(
            async ({
                where,
                create,
                update,
            }: {
                where: { userId_credentialId: { userId: string; credentialId: string } };
                create: Omit<StoredApprover, `createdAt`>;
                update: Partial<StoredApprover>;
            }) => {
                const held = approvers.find((row) => row.userId === where.userId_credentialId.userId && row.credentialId === where.userId_credentialId.credentialId);
                if (held !== undefined) {
                    Object.assign(held, update);
                    return held;
                }
                const row: StoredApprover = { createdAt: NOW, ...create };
                approvers.push(row);
                return row;
            },
        ),
        deleteMany: jest.fn(async ({ where }: { where: { userId: string; credentialId: string } }) => {
            const doomed = approvers.filter((row) => row.userId === where.userId && row.credentialId === where.credentialId);
            for (const row of doomed) {
                approvers.splice(approvers.indexOf(row), 1);
            }
            return { count: doomed.length };
        }),
    };
    const sandboxDelegate = {
        findUnique: jest.fn(async ({ where }: { where: { tokenDigest: string } }) => sandboxes.find((row) => row.tokenDigest === where.tokenDigest) ?? null),
        findFirst: jest.fn(async ({ where }: { where: { id: string; ownerId: string } }) => sandboxes.find((row) => row.id === where.id && row.ownerId === where.ownerId) ?? null),
    };
    const delegates = {
        sandbox: sandboxDelegate,
        wallet: walletDelegate,
        walletPayment: paymentDelegate,
        walletApproval: approvalDelegate,
        walletApprover: approverDelegate,
    };
    const db = { ...delegates, $transaction: jest.fn(async <T>(run: (tx: typeof delegates) => Promise<T>): Promise<T> => run(delegates)) };
    // SAFETY: every delegate method the wallet's routes, catch-up and erase check call is present above, answering in the
    // shape Prisma would for the fields they read; a call the fake lacks fails the suite naming it.
    const prisma: PrismaClient = db as never;
    return { db, prisma, wallets, payments, approvals, approvers, sandboxes };
};

export const fakeCustody = (over: Partial<CustodyGateway> = {}): CustodyGateway => ({
    provider: `generic`,
    wallet: jest.fn(async () => ({ id: `cw-1`, address: ADDRESS })),
    signTypedData: jest.fn(async () => `0x${`ab`.repeat(65)}`),
    ...over,
});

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
