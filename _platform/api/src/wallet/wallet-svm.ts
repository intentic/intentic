import type { WalletSignSvmBodySchema } from "@intentic/api-contract/ingress";
import { walletApprovalDigest } from "@intentic/sandbox-contract/protocol/wallet/wallet-approval";
import { checkSvmPayment, decodeSvmBase64, isSignedAs, SvmDecodeError, type SvmTransaction } from "@intentic/sandbox-contract/protocol/solana/x402-svm";
import { solanaUsdcNetworkOf, usdToAtomic } from "@intentic/sandbox-contract/x402";
import type { PrismaClient } from "@intentic/prisma";
import type { Logger } from "pino";
import type { z } from "zod";
import type { ChainReader } from "./wallet-chain.js";
import type { CustodyGateway } from "./wallet-custody.js";
import { type Minted, type MintRequest, unmint } from "./wallet-mint.js";
import { gatePayment, policyHost } from "./wallet-rules.js";
import { walletSelect } from "./wallet-store.js";

/* ONE x402 PAYMENT ON SOLANA, SIGNED (2026-12-21). The daemon builds the transaction; the custody provider signs whatever
 * it is handed. Between the two the platform reads the transaction back (sandbox-contract protocol/solana/x402-svm.ts
 * checkSvmPayment) against this account's wallet, the network's USDC from the platform's own table, and the recipient
 * and amount the request states, which are what the caps, the host lists and an approval's digest are judged by: so the
 * money that moves is exactly what was judged. Then the same rules as an EVM payment (wallet-rules.ts, wallet-mint.ts),
 * and a row keyed by the message's hash whose expiry is a block height the platform read itself: a sandbox naming a
 * short-lived blockhash could otherwise have its row expire, and the day's cap freed, while the payment can still land. */

// What the row's `validBefore` says of a Solana payment: an estimate of when its blockhash lapses (two lifetimes of
// about a minute), the moment a catch-up first asks; its real end is the block height.
export const LANDING_ESTIMATE_MS = 2 * 60_000;

export interface SvmSignDeps {
    readonly prisma: PrismaClient;
    readonly custody: CustodyGateway;
    readonly chain: ChainReader;
    readonly logger: Logger;
    readonly now: Date;
    // The routes' own minting: the wallet caught up with the chain, then the policy and the row in one transaction.
    readonly mint: (request: MintRequest) => Promise<Minted | { readonly status: 403 | 409 | 428 | 503; readonly message: string }>;
}

export interface SvmCaller {
    readonly ownerId: string;
    readonly sandboxId: string;
}

export type SvmSignAnswer =
    | { readonly ok: true; readonly transaction: string; readonly paymentId: string }
    | { readonly ok: false; readonly status: 400 | 403 | 404 | 409 | 428 | 502 | 503; readonly message: string };

const refused = (status: Extract<SvmSignAnswer, { ok: false }>["status"], message: string): SvmSignAnswer => ({ ok: false, status, message });

// The transaction the sandbox sent, decoded strictly, or why it is none.
const decoded = (base64: string): { readonly ok: true; readonly transaction: SvmTransaction } | { readonly ok: false; readonly reason: string } => {
    try {
        return { ok: true, transaction: decodeSvmBase64(base64) };
    } catch (error) {
        if (error instanceof SvmDecodeError) {
            return { ok: false, reason: error.message };
        }
        throw error;
    }
};

export const signSvmPayment = async (deps: SvmSignDeps, caller: SvmCaller, body: z.output<typeof WalletSignSvmBodySchema>): Promise<SvmSignAnswer> => {
    const { network, amountUsd, payTo } = body;
    const host = policyHost(body.host);
    const known = solanaUsdcNetworkOf(network);
    if (known === undefined) {
        return refused(400, `this platform signs Solana USDC on Solana and Solana Devnet only, not on ${network}`);
    }
    const sign = deps.custody.signSolanaTransaction;
    if (sign === undefined) {
        return refused(400, `this platform's custody provider holds no Solana accounts (WALLET_CUSTODY_PROVIDER=cdp does)`);
    }
    const wallet = await deps.prisma.wallet.findUnique({ where: { userId_network: { userId: caller.ownerId, network } }, select: walletSelect });
    if (wallet === null) {
        return refused(404, `no wallet exists for this account on ${network}`);
    }
    const read = decoded(body.transaction);
    if (!read.ok) {
        return refused(400, read.reason);
    }
    const { transaction } = read;
    const value = usdToAtomic(amountUsd);
    if (value <= 0n) {
        return refused(400, `nothing to sign: the payment moves no value`);
    }
    const checked = checkSvmPayment(transaction, { owner: wallet.address, payTo, mint: known.asset, decimals: known.decimals, amount: value });
    if (!checked.ok) {
        return refused(403, `the transaction is not the payment it states: ${checked.reason}`);
    }
    if (value > usdToAtomic(wallet.perPaymentMaxUsd)) {
        return refused(403, `$${amountUsd} is over this wallet's per-payment ceiling of $${wallet.perPaymentMaxUsd}`);
    }
    const gate = gatePayment(wallet, host, value);
    if (gate.kind === `deny`) {
        return refused(403, gate.reason);
    }
    let lastValidBlockHeight: bigint;
    try {
        lastValidBlockHeight = await deps.chain.svmLandingHeight(network);
    } catch (error) {
        deps.logger.warn({ err: error }, `wallet sign-svm: the chain's height could not be read`);
        return refused(503, `the Solana chain could not be read to bound this payment's lifetime; nothing was signed, try again`);
    }
    const minted = await deps.mint({
        wallet,
        userId: caller.ownerId,
        kind: `x402`,
        amountUsd,
        host,
        authorization: {
            to: payTo,
            nonce: checked.facts.messageHash,
            validBefore: String(Math.floor((deps.now.getTime() + LANDING_ESTIMATE_MS) / 1000)),
        },
        lastValidBlockHeight,
        approvalNeeded: gate.kind === `approval` ? gate.reason : undefined,
        approvalId: body.approvalId,
        // The subject an approval names, recomputed from what is signed: the transfer was just checked to pay `payTo`.
        digest: walletApprovalDigest({ kind: `payment`, network, payTo, amountUsd, host }),
        capped: true,
        sandboxId: caller.sandboxId,
        conversationId: body.conversationId,
        now: deps.now,
    });
    if (!(`paymentId` in minted)) {
        return refused(minted.status, minted.message);
    }
    let signed: string;
    try {
        signed = await sign(wallet.providerWalletId, network, body.transaction, minted.paymentId);
    } catch (error) {
        await unmint(deps.prisma, minted, deps.logger);
        deps.logger.warn({ err: error }, `wallet sign-svm failed`);
        return refused(502, error instanceof Error ? error.message : `the signature could not be produced`);
    }
    // The custody provider's answer, held to the transaction the platform checked: the same message, signed by this wallet.
    if (!isSignedAs(signed, transaction.messageBytes, wallet.address)) {
        // Nothing usable left the platform, so no row holds the cap; the provider's answer is not passed on.
        await unmint(deps.prisma, minted, deps.logger);
        deps.logger.error({ paymentId: minted.paymentId }, `wallet sign-svm: the custody provider's answer is not the checked transaction signed by this wallet`);
        return refused(502, `the custody provider's signature does not cover the checked transaction; nothing was signed`);
    }
    return { ok: true, transaction: signed, paymentId: minted.paymentId };
};
