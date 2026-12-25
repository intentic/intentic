import { randomBytes } from "node:crypto";
import { utcDayOf } from "@intentic/sandbox-contract/time/zone";
import { z } from "zod";
import { defineDocument } from "../store/evolution/documents.js";
import { openEntries } from "../store/open-document.js";
import { opt } from "../opt.js";
import { stateRelPath } from "../state-paths.js";

// One row per payment attempt that reached a signature request, plus declines and expiries; what the history command,
// status meter and daily-cap arithmetic read.
// A row opens pending before the signature and settles after the endpoint answers; an unreadable or unwritable ledger fails closed,
// and a pending or uncertain row counts against the caps until the platform or the chain says what became of it
// (wallet-reconcile.ts).
// This is the sandbox's own record, not the platform signer's unfakeable one; amounts are USD strings, converted
// through atomic units, never floats.

const ROWS_CAP = 500;
export const WHY_MAX = 280;

const PAYMENT_OUTCOMES = ["pending", "paid", "uncertain", "failed", "declined", "unanswered", "refused"] as const;

export const PaymentRowSchema = z.object({
    id: z.string(),
    // Epoch ms, stamped when the row opened.
    at: z.number(),
    url: z.string(),
    host: z.string(),
    payTo: z.string(),
    network: z.string(),
    amountUsd: z.string(),
    // `pending`: signature requested, not yet answered.
    // `paid`: endpoint served after payment, or the platform or the chain showed the authorization used.
    // `uncertain` (2026-12-21): the signature left and the endpoint did not confirm (it failed, refused or never
    // answered); it may still settle until the authorization expires, so it counts as spent until reconciled.
    // `failed`: the platform or the chain showed the authorization expired unused; nothing moved.
    // `declined`/`unanswered`: card said no / nobody answered; nothing signed.
    // `refused`: policy or signer said no; nothing moved.
    outcome: z.enum(PAYMENT_OUTCOMES),
    transaction: z.string().optional(),
    // Whether the payment settled without a card (the owner's guardrail let it through, within their cap).
    auto: z.boolean().optional(),
    why: z.string().optional(),
    // (2026-12-21) What reconciling the row needs: the conversation that paid (its own daily cap), the platform's id for
    // the signature, and the authorization's payer, nonce and expiry (seconds), which the token contract answers for.
    conversationId: z.string().optional(),
    paymentId: z.string().optional(),
    from: z.string().optional(),
    nonce: z.string().optional(),
    validBefore: z.string().optional(),
    // (2026-12-21) A Solana payment's: `nonce` is the SHA-256 of the signed message, hex (its transaction's signature
    // is the fee payer's, made after it left), and this the block height past which it can no longer land.
    lastValidBlockHeight: z.string().regex(/^\d+$/).optional(),
});
export type PaymentRow = z.infer<typeof PaymentRowSchema>;
export type PaymentOutcome = PaymentRow["outcome"];

export const walletLedgerDocument = defineDocument({
    path: stateRelPath(".intentic/records/wallet-ledger.json"),
    schema: PaymentRowSchema,
    granularity: "entries",
});

// The authorization a row's signature was asked over: who pays, its nonce, and the second it stops being valid; on
// Solana, the message's hash as its nonce and the block height its blockhash lapses at.
export interface SignedAuthorization {
    readonly from: string;
    readonly nonce: string;
    readonly validBefore: string;
    readonly lastValidBlockHeight?: string | undefined;
}

export interface OpenedPayment {
    readonly url: string;
    readonly host: string;
    readonly payTo: string;
    readonly network: string;
    readonly amountUsd: string;
    readonly auto: boolean;
    readonly why: string | undefined;
    // The conversation the payment is for, where one vouched for it.
    readonly conversationId?: string | undefined;
}

// What settling a row adds beside its outcome.
export interface SettledFacts {
    readonly transaction?: string | undefined;
    readonly paymentId?: string | undefined;
}

export interface WalletLedgerStore {
    // Appends a pending row, id for settle(); throws when unwritable, which the gate reads as refuse. `fits` is asked of
    // the rows in the same write, so payments made at once cannot each fit a cap alone: false writes nothing, and answers
    // undefined.
    readonly open: (payment: OpenedPayment, authorization?: SignedAuthorization, fits?: (rows: readonly PaymentRow[]) => boolean) => Promise<string | undefined>;
    // Moves a row on: from `pending` to anything, from `uncertain` only to `paid` or `failed` (what the platform or the
    // chain said), and never out of an outcome that is final, so a late writer cannot undo what reconciling found.
    readonly settle: (id: string, outcome: PaymentOutcome, facts?: SettledFacts) => Promise<void>;
    // A no-signature outcome (declined, unanswered, policy-refused), recorded in one write, no pending row.
    readonly record: (payment: OpenedPayment, outcome: "declined" | "unanswered" | "refused") => Promise<void>;
    // Throws when the ledger exists but cannot be read: an empty history would reopen the whole daily cap.
    readonly all: () => Promise<readonly PaymentRow[]>;
}

// Whether a row's money may have moved or may still: what the caps hold against.
const holdsSpend = (outcome: PaymentOutcome): boolean => outcome === "paid" || outcome === "pending" || outcome === "uncertain";

// Whether a row still waits to be told what became of its signature.
export const isOpen = (outcome: PaymentOutcome): boolean => outcome === "pending" || outcome === "uncertain";

// Today's payments in USDC atomic units: `paid` plus everything whose fate is unknown (pending, uncertain), so the cap
// stays conservative until the chain says otherwise. `conversationId` narrows it to the rows one conversation paid.
export const spentTodayAtomic = (rows: readonly PaymentRow[], nowMs: number, usdToAtomic: (usd: string) => bigint, conversationId?: string): bigint => {
    // UTC, and the refusal message says so ("the cap resets at midnight UTC", payment-offer.ts): a cap keyed to the owner's
    // own midnight would move every time they changed the setting.
    const today = utcDayOf(nowMs);
    let total = 0n;
    for (const row of rows) {
        if (holdsSpend(row.outcome) && utcDayOf(row.at) === today && (conversationId === undefined || row.conversationId === conversationId)) {
            total += usdToAtomic(row.amountUsd);
        }
    }
    return total;
};

// The rows kept once a record of spending passes its cap (this ledger, and cards/card-store.ts): the oldest go first, but
// never one of today (the daily caps read them) nor one still `open` (what it became is still owed), so a busy day can
// hold the record above the cap until it ends.
export const trimRows = <T extends { readonly at: number }>(rows: readonly T[], cap: number, nowMs: number, open: (row: T) => boolean): T[] => {
    let excess = rows.length - cap;
    if (excess <= 0) {
        return [...rows];
    }
    const today = utcDayOf(nowMs);
    return rows.filter((row) => {
        if (excess > 0 && !open(row) && utcDayOf(row.at) !== today) {
            excess -= 1;
            return false;
        }
        return true;
    });
};

// Whether a row may move from `from` to `to` (WalletLedgerStore.settle).
const moves = (from: PaymentOutcome, to: PaymentOutcome): boolean => from === "pending" || (from === "uncertain" && (to === "paid" || to === "failed"));

/** One row moved on by settle's rule; the same row where the move is not allowed (a paid row only gains its hash). */
export const settledRow = (row: PaymentRow, outcome: PaymentOutcome, facts: SettledFacts = {}): PaymentRow => {
    if (!moves(row.outcome, outcome)) {
        return row.outcome === "paid" && outcome === "paid" && row.transaction === undefined && facts.transaction !== undefined
            ? { ...row, transaction: facts.transaction }
            : row;
    }
    return {
        ...row,
        outcome,
        ...opt("transaction", facts.transaction),
        ...opt("paymentId", facts.paymentId),
    };
};

const rowOf = (payment: OpenedPayment, at: number, outcome: PaymentOutcome, authorization?: SignedAuthorization): PaymentRow => ({
    id: randomBytes(8).toString("hex"),
    at,
    url: payment.url,
    host: payment.host,
    payTo: payment.payTo,
    network: payment.network,
    amountUsd: payment.amountUsd,
    outcome,
    ...(payment.auto ? { auto: true } : {}),
    ...(payment.why !== undefined ? { why: payment.why.slice(0, WHY_MAX) } : {}),
    ...opt("conversationId", payment.conversationId),
    ...opt("from", authorization?.from),
    ...opt("nonce", authorization?.nonce),
    ...opt("validBefore", authorization?.validBefore),
    ...opt("lastValidBlockHeight", authorization?.lastValidBlockHeight),
});

// `cap` is the ledger's size past which old rows go (trimRows); a test passes a small one.
export const fileWalletLedger = (path: string, now: () => number = Date.now, cap = ROWS_CAP): WalletLedgerStore => {
    // One row at a time: a row this build cannot read is kept as written and reported, never the whole ledger.
    const file = openEntries(walletLedgerDocument, path, {
        mode: 0o600,
        // The cap's only memory of today's spend: a fresh ledger over an unreadable one would forget it.
        onUnreadable: "refuse",
    });
    const append = async (row: PaymentRow, fits: (rows: readonly PaymentRow[]) => boolean = () => true): Promise<boolean> => {
        let fitted = false;
        await file.update((rows) => {
            fitted = fits(rows);
            return fitted ? trimRows([...rows, row], cap, now(), (kept) => isOpen(kept.outcome)) : rows;
        });
        return fitted;
    };
    return {
        open: async (payment, authorization, fits) => {
            const row = rowOf(payment, now(), "pending", authorization);
            return (await append(row, fits)) ? row.id : undefined;
        },
        settle: async (id, outcome, facts) => {
            await file.update((rows) => rows.map((row) => (row.id === id ? settledRow(row, outcome, facts) : row)));
        },
        record: async (payment, outcome) => {
            await append(rowOf(payment, now(), outcome));
        },
        all: async () => {
            const state = await file.state();
            if (state.unreadable) {
                throw new Error(`the wallet ledger could not be read (${state.detail}), so today's spending is unknown`);
            }
            return state.value;
        },
    };
};
