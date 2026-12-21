import { type WalletPaymentRow, WalletPaymentRowSchema, type WalletSignerStatus } from "@intentic/api-contract/ingress";
import type { Prisma, PrismaClient } from "@intentic/prisma";
import { atomicToUsd, solanaUsdcNetworkOf, usdToAtomic } from "@intentic/sandbox-contract/x402";
import type { ChainReader } from "./wallet-chain.js";
import { storedPolicyOf, type WalletRow } from "./wallet-store.js";

/* THE SIGNER'S LEDGER (2026-12-21): what each signature became, read off the chain and never off a sandbox's report, and
 * the sums the daily cap and the owner's view are computed from. */

// After an authorization's window closes, how long its nonce must stay unused before the row reads `expired`: a public
// RPC answering "latest" from a node a few blocks behind must not free the cap for a payment that settled at the edge.
export const EXPIRY_MARGIN_MS = 5 * 60_000;

// The statuses that hold money against the day's cap: a signature still settleable, and one that settled.
const SPENDING_STATUSES = [`signed`, `settled`];

export const utcDay = (at: Date): string => at.toISOString().slice(0, 10);

export const paymentSelect = {
    id: true,
    kind: true,
    amountUsd: true,
    host: true,
    payTo: true,
    status: true,
    transaction: true,
    createdAt: true,
    validBefore: true,
    approved: true,
    wallet: { select: { network: true } },
} as const;
type PaymentRecord = Prisma.WalletPaymentGetPayload<{ select: typeof paymentSelect }>;

// A row as the contract speaks of it; parsed, so a column holding a word the contract lacks fails here, loudly.
export const paymentRowOf = (row: PaymentRecord): WalletPaymentRow =>
    WalletPaymentRowSchema.parse({
        id: row.id,
        network: row.wallet.network,
        kind: row.kind,
        amountUsd: row.amountUsd,
        host: row.host,
        payTo: row.payTo,
        status: row.status,
        transaction: row.transaction ?? undefined,
        createdAt: row.createdAt.toISOString(),
        validBefore: row.validBefore.toISOString(),
        approved: row.approved,
    });

// The account's payments on one network, newest first: the ones named, or the latest `limit`.
export const paymentsOf = async (
    prisma: Pick<PrismaClient, "walletPayment">,
    query: { readonly userId: string; readonly walletId: string; readonly ids?: readonly string[] | undefined; readonly limit?: number | undefined },
): Promise<WalletPaymentRow[]> => {
    const rows = await prisma.walletPayment.findMany({
        // An undefined filter is Prisma's "no filter": every row of the wallet when no ids are named.
        where: { userId: query.userId, walletId: query.walletId, id: query.ids === undefined ? undefined : { in: [...query.ids] } },
        orderBy: { createdAt: `desc` },
        take: query.ids === undefined ? (query.limit ?? 50) : query.ids.length,
        select: paymentSelect,
    });
    return rows.map(paymentRowOf);
};

// What today's agent payments hold against the cap, in atomic units: signed and settled x402 rows of the UTC day.
// A withdrawal is the owner's own money leaving and never counts; an expired signature frees what it held.
export const spentToday = async (prisma: Pick<Prisma.TransactionClient, "walletPayment">, walletId: string, now: Date): Promise<bigint> => {
    const today = await prisma.walletPayment.findMany({
        where: { walletId, day: utcDay(now), kind: `x402`, status: { in: SPENDING_STATUSES } },
        select: { amountUsd: true },
    });
    return today.reduce((total, row) => total + usdToAtomic(row.amountUsd), 0n);
};

const spentTodayUsd = async (prisma: Pick<Prisma.TransactionClient, "walletPayment">, walletId: string, now: Date): Promise<string> =>
    atomicToUsd(await spentToday(prisma, walletId, now));

// One signed row as a catch-up reads it (wallet-reconcile.ts).
export interface PendingPayment {
    readonly id: string;
    readonly nonce: string | null;
    readonly validBefore: Date;
    // (2026-12-21) A Solana row's: the transaction an endpoint said it settled as, unchecked until the chain agrees, the
    // last height it could land at, and when it was signed.
    readonly transaction: string | null;
    readonly lastValidBlockHeight: bigint | null;
    readonly createdAt: Date;
    readonly wallet: { readonly network: string; readonly address: string };
}

/* A SOLANA ROW is keyed by its message's hash and asked as a whole (x402-svm-chain.ts readSvmPayment): a transaction
 * carrying the message landed and succeeded settles it, with that transaction; a height past its last valid one with no
 * such transaction expires it. Its expiry needs no margin of time: the height is the chain's own clock. */
const readSolanaPayment = async (
    prisma: Pick<PrismaClient, "walletPayment">,
    chain: ChainReader,
    row: PendingPayment & { readonly nonce: string },
    now: Date,
): Promise<`signed` | `settled` | `expired`> => {
    if (row.lastValidBlockHeight === null) {
        return `signed`;
    }
    const read = await chain.svmPayment(row.wallet.network, {
        payer: row.wallet.address,
        messageHash: row.nonce,
        lastValidBlockHeight: row.lastValidBlockHeight,
        transaction: row.transaction ?? undefined,
        signedAt: Math.floor(row.createdAt.getTime() / 1000),
    });
    if (read.state === `settled`) {
        await prisma.walletPayment.updateMany({ where: { id: row.id, status: `signed` }, data: { status: `settled`, settledAt: now, transaction: read.transaction } });
        return `settled`;
    }
    if (read.state === `lapsed`) {
        await prisma.walletPayment.updateMany({ where: { id: row.id, status: `signed` }, data: { status: `expired` } });
        return `expired`;
    }
    return `signed`;
};

/* Asks the token contract what became of one signed row and moves it: `settled` once its nonce is used, `expired` once its
 * window closed (plus the margin) with the nonce unused; a Solana row asks the chain for its message instead. Answers the status it leaves the row in. A row with no nonce
 * (from before 2026-12-21; the migration settled those) has nothing to read and stays. The chain's failure is thrown,
 * for the caller to tolerate. Only a row still `signed` is written, so a racing read cannot move one twice. */
export const readPayment = async (
    prisma: Pick<PrismaClient, "walletPayment">,
    chain: ChainReader,
    row: PendingPayment,
    now: Date,
): Promise<`signed` | `settled` | `expired`> => {
    if (row.nonce === null) {
        return `signed`;
    }
    if (solanaUsdcNetworkOf(row.wallet.network) !== undefined) {
        return readSolanaPayment(prisma, chain, { ...row, nonce: row.nonce }, now);
    }
    if (await chain.authorizationUsed(row.wallet.network, row.wallet.address, row.nonce)) {
        await prisma.walletPayment.updateMany({ where: { id: row.id, status: `signed` }, data: { status: `settled`, settledAt: now } });
        return `settled`;
    }
    if (now.getTime() > row.validBefore.getTime() + EXPIRY_MARGIN_MS) {
        await prisma.walletPayment.updateMany({ where: { id: row.id, status: `signed` }, data: { status: `expired` } });
        return `expired`;
    }
    return `signed`;
};

export const pendingSelect = {
    id: true,
    nonce: true,
    validBefore: true,
    transaction: true,
    lastValidBlockHeight: true,
    createdAt: true,
    wallet: { select: { network: true, address: true } },
} as const;

/* THE WALLET AS THE SIGNER WILL JUDGE THE NEXT PAYMENT: the owner's numbers as stored, today's spend by these rows, and the
 * balance off the chain, left out when the chain could not be read (a status read never fails on an RPC's account). */
export const signerStatusOf = async (
    prisma: Pick<PrismaClient, "walletPayment">,
    chain: ChainReader,
    wallet: WalletRow,
    now: Date,
): Promise<WalletSignerStatus> => {
    const [spent, balance] = await Promise.all([
        spentTodayUsd(prisma, wallet.id, now),
        chain.balance(wallet.network, wallet.address).then(
            (atomic) => atomicToUsd(atomic),
            () => undefined,
        ),
    ]);
    return { ...storedPolicyOf(wallet), address: wallet.address, spentTodayUsd: spent, balanceUsd: balance };
};
