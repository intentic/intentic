import { errorMessage } from "@intentic/base/errors";
import { latestBlockhash, latestLandingHeight, type RecentBlockhash } from "@intentic/sandbox-contract/protocol/solana/x402-svm-chain";
import { type BuiltSvmTransfer, buildSvmTransfer, isSolanaAddress, randomMemo } from "@intentic/sandbox-contract/protocol/solana/x402-svm";
import type { SolanaUsdcNetwork } from "@intentic/sandbox-contract/x402";
import type { PaymentQuote, SvmTerms } from "./x402.js";

/* A SOLANA PAYMENT'S TRANSACTION (2026-12-21), built the way the x402 SVM exact scheme has the client build it
 * (specs/schemes/exact/scheme_exact_svm.md): a compute-unit limit and price, one TransferChecked of the quoted amount of
 * the network's USDC from this wallet's token account to the payTo's, and a memo. The facilitator named by
 * `extra.feePayer` pays the fee, adds its signature and sends it. Built here unsigned; the platform reads it back before
 * it signs (_platform/api wallet-svm.ts), and wallet-pay.ts checks that the platform signed exactly these bytes before
 * they leave. */

// The chain reads a build needs, injected so a test runs without an RPC.
export interface SvmChain {
    // A blockhash and the last block height it lands by.
    readonly latestBlockhash: (network: SolanaUsdcNetwork) => Promise<RecentBlockhash>;
    // The height past which no blockhash valid now can land: the bound for a seller's blockhash, whose own is not said.
    readonly landingHeight: (network: SolanaUsdcNetwork) => Promise<bigint>;
}

const RPC_TIMEOUT_MS = 10_000;

export const publicSvmChain: SvmChain = {
    latestBlockhash: (network) => latestBlockhash(network, fetch, AbortSignal.timeout(RPC_TIMEOUT_MS)),
    landingHeight: (network) => latestLandingHeight(network, fetch, AbortSignal.timeout(RPC_TIMEOUT_MS)),
};

// How long a Solana payment can still land after it is signed, in seconds: a blockhash lives 150 blocks (about a
// minute), bounded at twice that. The ledger keeps it as the row's `validBefore`, before which no reconcile asks.
export const SVM_LANDS_WITHIN_S = 120;

export interface SvmTransfer {
    readonly built: BuiltSvmTransfer;
    // The block height after which the transaction can no longer land.
    readonly lastValidBlockHeight: bigint;
}

// The seller's blockhash where it offered one, as the reference client takes it, bounded by this side's own read; else
// the network's latest.
const blockhashFor = async (chain: SvmChain, network: SolanaUsdcNetwork, terms: SvmTerms): Promise<RecentBlockhash> =>
    terms.recentBlockhash === undefined
        ? chain.latestBlockhash(network)
        : { blockhash: terms.recentBlockhash, lastValidBlockHeight: await chain.landingHeight(network) };

/** The transaction this quote asks `owner` to sign, or why there is none; nothing is signed either way. */
export const buildSvmPayment = async (
    chain: SvmChain,
    network: SolanaUsdcNetwork,
    quote: PaymentQuote,
    owner: string,
): Promise<SvmTransfer | { readonly refusal: string }> => {
    const terms = quote.svm;
    if (terms === undefined) {
        return { refusal: "the endpoint's Solana price names no fee payer" };
    }
    if (!isSolanaAddress(quote.payTo)) {
        return { refusal: `the endpoint's payTo (${quote.payTo.slice(0, 60)}) is not a Solana address` };
    }
    let recent: RecentBlockhash;
    try {
        recent = await blockhashFor(chain, network, terms);
    } catch (error) {
        return { refusal: `${network.label}'s RPC could not be read for a recent blockhash (${errorMessage(error)})` };
    }
    try {
        const built = buildSvmTransfer({
            feePayer: terms.feePayer,
            owner,
            payTo: quote.payTo,
            mint: network.asset,
            decimals: network.decimals,
            amount: quote.amountAtomic,
            blockhash: recent.blockhash,
            memo: terms.memo ?? randomMemo(),
        });
        return { built, lastValidBlockHeight: recent.lastValidBlockHeight };
    } catch (error) {
        return { refusal: `its transaction could not be built (${errorMessage(error)})` };
    }
};
