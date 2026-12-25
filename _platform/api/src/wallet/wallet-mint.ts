import type { Prisma, PrismaClient } from "@intentic/prisma";
import { utcDayOf } from "@intentic/sandbox-contract/time/zone";
import { atomicToUsd, normalizeUsd, usdToAtomic } from "@intentic/sandbox-contract/x402";
import type { Logger } from "pino";
import type { TransferAuthorization } from "./wallet-custody.js";
import { spentToday } from "./wallet-ledger.js";
import { approvalProblem } from "./wallet-rules.js";
import type { WalletRow } from "./wallet-store.js";

/* ONE SIGNATURE'S ROW, WRITTEN BEFORE THE SIGNATURE EXISTS (2026-12-21). The day's total is read, the approval spent and
 * the payment row written in one serializable transaction, so two racing requests can never both be told yes, and an
 * approval releases exactly one signature. Shared by the sandbox's x402 payments (wallet.routes.ts) and the owner's
 * withdrawals (wallet-withdraw.ts). */

// The refusals the transaction raises on purpose, with the status each answers; anything else it throws is the database.
export class SignRefused extends Error {
    constructor(
        readonly status: 403 | 409 | 428,
        message: string,
    ) {
        super(message);
        this.name = `SignRefused`;
    }
}

export interface MintRequest {
    readonly wallet: WalletRow;
    readonly userId: string;
    readonly kind: `x402` | `withdraw`;
    readonly amountUsd: string;
    readonly host: string;
    // The recipient, the replay key and the end of the window. A Solana payment states its recipient, its message's hash
    // as the key, and an estimate of its window, with `lastValidBlockHeight` the real end (wallet-svm.ts).
    readonly authorization: Pick<TransferAuthorization, "to" | "nonce" | "validBefore">;
    readonly lastValidBlockHeight?: bigint | undefined;
    // Why the owner's approval is needed, or undefined where the payment may be signed unasked.
    readonly approvalNeeded: string | undefined;
    readonly approvalId: string | undefined;
    // The digest an approval must carry to release this payment.
    readonly digest: string;
    // Whether the day's cap applies: a sandbox's payment, never the owner's own withdrawal.
    readonly capped: boolean;
    readonly sandboxId?: string | undefined;
    readonly conversationId?: string | undefined;
    readonly now: Date;
}

export interface Minted {
    readonly paymentId: string;
    // The approval this signature spent, given back if the signature never comes to exist.
    readonly approvalId: string | undefined;
    // The row was already there: the same authorization asked again (a retry whose answer was lost), signed again and
    // counted once. Its row is not this request's to drop.
    readonly repeated: boolean;
}

const refuseApproval = (reason: string): never => {
    throw new SignRefused(428, `approval_required: ${reason}; the owner approves it on the platform (wallet.approve) and the sandbox asks again with its approvalId`);
};

type Tx = Prisma.TransactionClient;

// The same recipient: a hex address in any case, a base58 one (Solana) only exactly, since its case is significant.
const samePayee = (a: string, b: string): boolean => (/^0x[0-9a-fA-F]+$/.test(a) ? a.toLowerCase() === b.toLowerCase() : a === b);

// The same nonce twice: the very same authorization again is a retry and signs again under its first row (on chain one
// nonce settles once, so the second signature can move nothing more); anything else under that nonce is refused.
const repeatOf = async (tx: Tx, request: MintRequest, nonce: string, validBefore: Date): Promise<Minted | undefined> => {
    const prior = await tx.walletPayment.findUnique({
        where: { walletId_nonce: { walletId: request.wallet.id, nonce } },
        select: { id: true, kind: true, amountUsd: true, payTo: true, validBefore: true },
    });
    if (prior === null) {
        return undefined;
    }
    const same =
        prior.kind === request.kind &&
        usdToAtomic(prior.amountUsd) === usdToAtomic(request.amountUsd) &&
        samePayee(prior.payTo, request.authorization.to) &&
        prior.validBefore.getTime() === validBefore.getTime();
    if (!same) {
        throw new SignRefused(409, `this authorization's nonce was already signed for another payment`);
    }
    return { paymentId: prior.id, approvalId: undefined, repeated: true };
};

// Spends the approval given when it releases this payment and answers it; refuses where one is needed and none holds.
// An approval that does not hold is only fatal where one is needed: below the ceiling the payment is signed unasked.
const spendApproval = async (tx: Tx, request: MintRequest): Promise<{ readonly id: string; readonly method: string } | undefined> => {
    if (request.approvalId === undefined) {
        if (request.approvalNeeded !== undefined) {
            const to = request.host === `` ? `` : ` to ${request.host}`;
            refuseApproval(`$${normalizeUsd(request.amountUsd)}${to} needs the owner's approval: ${request.approvalNeeded}`);
        }
        return undefined;
    }
    const approval = await tx.walletApproval.findFirst({
        where: { id: request.approvalId, userId: request.userId },
        select: { id: true, kind: true, digest: true, method: true, expiresAt: true, spentAt: true },
    });
    const kind = request.kind === `x402` ? `payment` : `withdraw`;
    const problem = approvalProblem(approval, { kind, digest: request.digest, requirePasskey: request.wallet.requirePasskey, now: request.now });
    if (problem !== undefined || approval === null) {
        if (request.approvalNeeded !== undefined) {
            refuseApproval(`${request.approvalNeeded}, and the approval given does not release it: ${problem ?? `it is not this account's`}`);
        }
        return undefined;
    }
    await tx.walletApproval.update({ where: { id: approval.id }, data: { spentAt: request.now } });
    return { id: approval.id, method: approval.method };
};

const assertUnderCap = async (tx: Tx, request: MintRequest): Promise<void> => {
    const spent = await spentToday(tx, request.wallet.id, request.now);
    if (spent + usdToAtomic(request.amountUsd) > usdToAtomic(request.wallet.dailyCapUsd)) {
        throw new SignRefused(
            403,
            `$${request.amountUsd} would pass this wallet's $${request.wallet.dailyCapUsd} daily cap: $${atomicToUsd(spent)} is already spent today`,
        );
    }
};

export const mintPayment = async (prisma: PrismaClient, request: MintRequest): Promise<Minted> => {
    const validBefore = new Date(Number(request.authorization.validBefore) * 1000);
    const nonce = request.authorization.nonce.toLowerCase();
    return prisma.$transaction(
        async (tx) => {
            const repeat = await repeatOf(tx, request, nonce, validBefore);
            if (repeat !== undefined) {
                return repeat;
            }
            const approved = await spendApproval(tx, request);
            if (request.capped) {
                await assertUnderCap(tx, request);
            }
            const row = await tx.walletPayment.create({
                data: {
                    walletId: request.wallet.id,
                    userId: request.userId,
                    day: utcDayOf(request.now.getTime()),
                    kind: request.kind,
                    amountUsd: request.amountUsd,
                    host: request.host,
                    payTo: request.authorization.to,
                    status: `signed`,
                    nonce,
                    validBefore,
                    lastValidBlockHeight: request.lastValidBlockHeight ?? null,
                    approvalId: approved?.id ?? null,
                    approved: approved?.method ?? `unasked`,
                    sandboxId: request.sandboxId ?? null,
                    conversationId: request.conversationId ?? null,
                },
                select: { id: true },
            });
            return { paymentId: row.id, approvalId: approved?.id, repeated: false };
        },
        { isolationLevel: `Serializable` },
    );
};

/* A row whose signature never came to exist is dropped, not left as a phantom spend: no authorization exists to ever
 * settle it, and leaving it would eat the daily cap for a payment that never happened. Its approval is given back, so
 * the owner's yes still stands for the retry. */
export const unmint = async (prisma: PrismaClient, minted: Minted, logger: Logger): Promise<void> => {
    if (minted.repeated) {
        return;
    }
    await prisma.walletPayment
        .delete({ where: { id: minted.paymentId } })
        .catch((error: Error) =>
            logger.error({ err: error, paymentId: minted.paymentId }, `wallet sign: an unsigned payment row could not be dropped; it counts against today's cap`),
        );
    if (minted.approvalId !== undefined) {
        await prisma.walletApproval
            .update({ where: { id: minted.approvalId }, data: { spentAt: null } })
            .catch((error: Error) => logger.warn({ err: error, approvalId: minted.approvalId }, `wallet sign: an approval could not be given back`));
    }
};
