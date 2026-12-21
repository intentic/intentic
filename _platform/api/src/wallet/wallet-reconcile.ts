import type { PrismaClient } from "@intentic/prisma";
import type { Logger } from "pino";
import type { ChainReader } from "./wallet-chain.js";
import { EXPIRY_MARGIN_MS, pendingSelect, readPayment } from "./wallet-ledger.js";

/* THE CHAIN'S WORD ON ONE WALLET'S OPEN SIGNATURES, read when someone reads the wallet (2026-12-21). No timer sweeps every
 * wallet: what a `signed` row becomes only matters to whoever reads it next, so the reads that depend on it catch it up
 * first. A signature (`overdue`) and the status ask about rows whose window closed five minutes ago, the ones that may
 * still hold the day's cap; the history and the daemon's payment list (`open`) ask about every open row, so a settled
 * payment its daemon never reported reads as settled. A used nonce settles a row, a closed window with the nonce unused
 * expires it, and a row the chain could not be read for stays `signed` (still counted, the safe side) for the next read.
 * The daemon's settle report reads its one row at once (wallet.routes.ts). */

// Rows read per catch-up: a wallet idle through an RPC outage drains over its next few reads, not in one burst.
const BATCH = 20;

export type CatchUpScope = `overdue` | `open`;

export interface CatchUpOutcome {
    readonly read: number;
    readonly settled: number;
    readonly expired: number;
    readonly unreadable: number;
}

export const catchUpWallet = async (
    prisma: Pick<PrismaClient, "walletPayment">,
    chain: ChainReader,
    logger: Logger,
    walletId: string,
    scope: CatchUpScope,
    now: Date,
): Promise<CatchUpOutcome> => {
    const rows = await prisma.walletPayment.findMany({
        where: {
            walletId,
            status: `signed`,
            nonce: { not: null },
            validBefore: scope === `overdue` ? { lt: new Date(now.getTime() - EXPIRY_MARGIN_MS) } : undefined,
        },
        orderBy: { validBefore: `asc` },
        take: BATCH,
        select: pendingSelect,
    });
    let settled = 0;
    let expired = 0;
    let unreadable = 0;
    for (const row of rows) {
        try {
            // one RPC read per row, in order, so a public RPC is not handed a burst
            const status = await readPayment(prisma, chain, row, now);
            settled += status === `settled` ? 1 : 0;
            expired += status === `expired` ? 1 : 0;
        } catch (error) {
            unreadable += 1;
            logger.debug({ err: error, paymentId: row.id }, `wallet catch-up: the chain could not be read for a payment; the next read asks again`);
        }
    }
    const outcome = { read: rows.length, settled, expired, unreadable };
    if (settled + expired + unreadable > 0) {
        logger.info({ walletId, scope, ...outcome }, `wallet catch-up`);
    }
    return outcome;
};
