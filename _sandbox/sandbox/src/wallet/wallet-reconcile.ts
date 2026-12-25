import type { WalletPaymentRow } from "@intentic/api-contract/ingress";
import type { AuditEvent } from "@intentic/sandbox-contract/schemas/audit";
import type { SvmPaymentQuery, SvmPaymentState } from "@intentic/sandbox-contract/protocol/solana/x402-svm-chain";
import { type SolanaUsdcNetwork, solanaUsdcNetworkOf, type UsdcNetwork, usdcNetworkOf } from "@intentic/sandbox-contract/x402";
import { opt } from "../opt.js";
import { walletActor, walletAuditEvent } from "./wallet-audit.js";
import { isOpen, type PaymentRow, type WalletLedgerStore } from "./wallet-ledger.js";
import type { SignerPayments } from "./wallet-signer.js";

/* WHAT A SIGNATURE BECAME (2026-12-21). Once a signed authorization leaves this sandbox the endpoint decides nothing:
 * whoever holds it can settle it until it expires, and an endpoint that answered 500 may have settled it all the same.
 * So a row the gate could not close stays `pending` or `uncertain`, counting against the caps, until one of two
 * witnesses speaks:
 *   - the platform's own record of the signature (ingress `walletPayments`): `settled` is paid, `expired` is failed
 *     (nothing moved), `signed` is still open;
 *   - where the platform cannot say (one from before the route, unreachable, a row it does not know), the token contract
 *     itself, once the authorization's `validBefore` has passed by a margin: its nonce used is paid, unused is failed.
 *     (2026-12-21) On Solana, the chain's own ledger: the payment's message found landed in the wallet's history is
 *     paid, and one whose blockhash lapsed without it (or that landed and failed) is failed.
 * Nothing else ever closes a row: an endpoint's word, a timeout and a restart never mark one failed.
 * Run by `wallet status` and `wallet history`, and on a light timer while any row is open. */

// How long past an authorization's `validBefore` the chain is asked: a block's clock may trail this one, and a
// transaction sent just before expiry may land in a block stamped just before it.
export const CHAIN_GRACE_S = 120;
// The most chain reads one pass makes, so a ledger full of old rows costs a bounded number of RPC calls.
const CHAIN_READS_MAX = 20;
// How often the timer looks while a row is open.
const RECONCILE_EVERY_MS = 60_000;

export interface ReconcileDeps {
    readonly ledger: WalletLedgerStore;
    readonly payments: SignerPayments;
    // `authorizationState` on the network's USDC; throws where the chain could not be read.
    readonly authorizationUsed: (network: UsdcNetwork, from: string, nonce: string) => Promise<boolean>;
    // (2026-12-21) What became of a Solana payment, found by its message; throws where the chain could not be read.
    // Absent: a Solana row waits for the platform's word alone.
    readonly svmPayment?: (network: SolanaUsdcNetwork, query: SvmPaymentQuery) => Promise<SvmPaymentState>;
    readonly audit: (event: AuditEvent) => void;
    // A read that failed (a pass, or one chain read, which leaves its row open for the next pass).
    readonly warn: (error: Error) => void;
    readonly now?: () => number;
}

// What a pass found: rows closed, and rows still open that a later pass can close.
export interface ReconcileResult {
    readonly closed: number;
    readonly open: number;
}

// What closes one row, and the witness that said so.
interface Verdict {
    readonly outcome: "paid" | "failed";
    readonly transaction?: string | undefined;
    readonly by: string;
}

// Whether the chain could answer for a row's payment: an authorization on Base, a message and its last height on Solana.
const chainKnows = (row: PaymentRow): boolean =>
    row.nonce !== undefined &&
    row.from !== undefined &&
    row.validBefore !== undefined &&
    (usdcNetworkOf(row.network) !== undefined || (solanaUsdcNetworkOf(row.network) !== undefined && row.lastValidBlockHeight !== undefined));

// Whether anything could ever close a row: a platform id to ask about, or a payment the chain can answer for.
const reconcilable = (row: PaymentRow): boolean => row.paymentId !== undefined || chainKnows(row);

// The platform's rows for every open row it was given an id for, by id; undefined per network it could not answer for.
const platformRows = async (deps: ReconcileDeps, rows: readonly PaymentRow[]): Promise<ReadonlyMap<string, WalletPaymentRow>> => {
    const ids = new Map<string, string[]>();
    for (const row of rows) {
        if (row.paymentId !== undefined) {
            ids.set(row.network, [...(ids.get(row.network) ?? []), row.paymentId]);
        }
    }
    const found = new Map<string, WalletPaymentRow>();
    for (const [network, wanted] of ids) {
        const answered = await deps.payments(network, wanted.slice(0, 200));
        for (const payment of answered ?? []) {
            found.set(payment.id, payment);
        }
    }
    return found;
};

// The platform's word: settled is paid, expired is failed, and `signed` (it is still watching the chain) closes nothing.
const platformVerdict = (platform: WalletPaymentRow): Verdict | undefined => {
    if (platform.status === "settled") {
        return { outcome: "paid", transaction: platform.transaction, by: "the platform saw it settled" };
    }
    return platform.status === "expired" ? { outcome: "failed", by: "the platform saw it expire unused" } : undefined;
};

// Solana's word on one payment: landed is paid, lapsed is failed, and a payment that may still land closes nothing.
const svmVerdict = async (deps: ReconcileDeps, row: PaymentRow, from: string, nonce: string): Promise<Verdict | undefined> => {
    const network = solanaUsdcNetworkOf(row.network);
    if (network === undefined || deps.svmPayment === undefined || row.lastValidBlockHeight === undefined) {
        return undefined;
    }
    const found = await deps.svmPayment(network, {
        payer: from,
        messageHash: nonce,
        lastValidBlockHeight: BigInt(row.lastValidBlockHeight),
        transaction: row.transaction,
        signedAt: Math.floor(row.at / 1000),
    });
    if (found.state === "settled") {
        return { outcome: "paid", transaction: found.transaction, by: "the chain shows the transaction landed" };
    }
    return found.state === "lapsed" ? { outcome: "failed", by: "the chain shows the transaction can no longer land, and moved nothing" } : undefined;
};

// The chain's word on a row the platform could not speak for, asked only once its authorization can no longer be
// settled and while the pass has reads left. Undefined where it was not asked or could not be read.
const chainVerdict = async (deps: ReconcileDeps, row: PaymentRow, nowMs: number, reads: { left: number }): Promise<Verdict | undefined> => {
    const { from, nonce, validBefore } = row;
    if (!chainKnows(row) || from === undefined || nonce === undefined || validBefore === undefined) {
        return undefined;
    }
    if (nowMs / 1000 < Number(validBefore) + CHAIN_GRACE_S || reads.left <= 0) {
        return undefined;
    }
    reads.left -= 1;
    const network = usdcNetworkOf(row.network);
    try {
        if (network === undefined) {
            return await svmVerdict(deps, row, from, nonce);
        }
        return (await deps.authorizationUsed(network, from, nonce))
            ? { outcome: "paid", by: "the chain shows the authorization used" }
            : { outcome: "failed", by: "the chain shows the authorization expired unused" };
    } catch (error) {
        deps.warn(error instanceof Error ? error : new Error(String(error)));
        return undefined;
    }
};

/** One pass over the open rows: each one the platform or the chain can answer for is closed, and recorded on the trail. */
export const reconcilePayments = async (deps: ReconcileDeps): Promise<ReconcileResult> => {
    const now = deps.now ?? Date.now;
    const open = (await deps.ledger.all()).filter((row) => isOpen(row.outcome) && reconcilable(row));
    if (open.length === 0) {
        return { closed: 0, open: 0 };
    }
    const told = await platformRows(deps, open);
    const reads = { left: CHAIN_READS_MAX };
    let closed = 0;
    for (const row of open) {
        const platform = row.paymentId === undefined ? undefined : told.get(row.paymentId);
        const verdict = platform === undefined ? await chainVerdict(deps, row, now(), reads) : platformVerdict(platform);
        if (verdict === undefined) {
            continue;
        }
        await deps.ledger.settle(row.id, verdict.outcome, { ...opt("transaction", verdict.transaction) });
        closed += 1;
        deps.audit(
            walletAuditEvent(verdict.outcome, walletActor(undefined, "wallet reconcile"), {
                host: row.host,
                network: row.network,
                amountUsd: row.amountUsd,
                payTo: row.payTo,
                paymentId: row.paymentId,
                transaction: verdict.transaction,
                reason: verdict.by,
            }),
        );
    }
    return { closed, open: open.length - closed };
};

export interface Reconciler<R> {
    // One pass now, or the one already running.
    readonly run: () => Promise<R>;
    // Arms the timer where it is not armed: a row was just left open.
    readonly kick: () => void;
    readonly stop: () => void;
}
export type WalletReconciler = Reconciler<ReconcileResult>;

/** Passes one at a time, and the timer that runs them while a pass leaves a row open; cards/card-reconcile.ts runs its own on it. */
export const createReconciler = <R extends { readonly open: number }>(pass: () => Promise<R>, warn: (error: Error) => void, everyMs: number): Reconciler<R> => {
    let running: Promise<R> | undefined;
    let timer: NodeJS.Timeout | undefined;
    let stopped = false;
    const arm = (): void => {
        if (timer !== undefined || stopped) {
            return;
        }
        timer = setTimeout(() => {
            timer = undefined;
            void run().catch(warn);
        }, everyMs);
        timer.unref();
    };
    const run = (): Promise<R> => {
        running ??= pass()
            .then((result) => {
                if (result.open > 0) {
                    arm();
                }
                return result;
            })
            .finally(() => {
                running = undefined;
            });
        return running;
    };
    return {
        run,
        kick: arm,
        stop: () => {
            stopped = true;
            clearTimeout(timer);
            timer = undefined;
        },
    };
};

export const createWalletReconciler = (deps: ReconcileDeps): WalletReconciler => createReconciler(() => reconcilePayments(deps), deps.warn, RECONCILE_EVERY_MS);
