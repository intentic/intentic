import {
    readAuthorizationUsed,
    readUsdcBalance,
    type SolanaUsdcNetwork,
    solanaUsdcNetworkOf,
    type UsdcNetwork,
    usdcNetworkOf,
} from "@intentic/sandbox-contract/x402";
import {
    latestBlockhash,
    latestLandingHeight,
    readSvmPayment,
    readSvmUsdcBalance,
    type RecentBlockhash,
    sendSvmTransaction,
    simulateSvmTransaction,
    type SvmPaymentQuery,
    type SvmPaymentState,
    type SvmSimulationFailure,
} from "@intentic/sandbox-contract/protocol/solana/x402-svm-chain";

/* What the chain says, the one authority on whether money moved (2026-12-21). The signer's rows leave `signed` only on
 * this word: the token contract's authorizationState for the nonce, or on Solana the transaction carrying the payment's
 * message, or its blockhash's expiry with none. A seam so tests read a fake chain. */
export interface ChainReader {
    // Whether `authorizer`'s EIP-3009 `nonce` is spent on `network`'s USDC (settled, or cancelled, which the platform never does).
    readonly authorizationUsed: (network: string, authorizer: string, nonce: string) => Promise<boolean>;
    // `owner`'s USDC balance on `network`, atomic units, either family.
    readonly balance: (network: string, owner: string) => Promise<bigint>;
    // (2026-12-21) What became of a Solana payment known by its message (sandbox-contract
    // protocol/solana/x402-svm-chain.ts).
    readonly svmPayment: (network: string, query: SvmPaymentQuery) => Promise<SvmPaymentState>;
    // The last block height at which a Solana transaction signed now could land, by this platform's own reading.
    readonly svmLandingHeight: (network: string) => Promise<bigint>;
    // (2026-12-21) The platform's own Solana withdrawal (wallet-withdraw.ts), the one thing it tells the chain: a blockhash
    // to build on, the transaction tried unsigned (why the chain would refuse it, or undefined), and the signed one sent
    // through this RPC, answering its signature.
    readonly svmBlockhash: (network: string) => Promise<RecentBlockhash>;
    readonly svmSimulate: (network: string, transaction: string) => Promise<SvmSimulationFailure | undefined>;
    readonly svmSend: (network: string, transaction: string) => Promise<string>;
}

const known = (network: string): UsdcNetwork => {
    const entry = usdcNetworkOf(network);
    if (entry === undefined) {
        throw new Error(`no USDC contract is known on ${network}`);
    }
    return entry;
};

const knownSolana = (network: string): SolanaUsdcNetwork => {
    const entry = solanaUsdcNetworkOf(network);
    if (entry === undefined) {
        throw new Error(`no Solana USDC mint is known on ${network}`);
    }
    return entry;
};

// Each read is bounded (the contract's helpers time out at 15 s); callers treat a throw as "the chain could not be read".
export const chainReader = (fetchFn: typeof fetch = fetch): ChainReader => ({
    authorizationUsed: (network, authorizer, nonce) => readAuthorizationUsed(known(network), authorizer, nonce, fetchFn),
    balance: (network, owner) => {
        const solana = solanaUsdcNetworkOf(network);
        return solana === undefined ? readUsdcBalance(known(network), owner, fetchFn) : readSvmUsdcBalance(solana, owner, fetchFn);
    },
    svmPayment: (network, query) => readSvmPayment(knownSolana(network), query, fetchFn),
    svmLandingHeight: (network) => latestLandingHeight(knownSolana(network), fetchFn),
    svmBlockhash: (network) => latestBlockhash(knownSolana(network), fetchFn),
    svmSimulate: (network, transaction) => simulateSvmTransaction(knownSolana(network), transaction, fetchFn),
    svmSend: (network, transaction) => sendSvmTransaction(knownSolana(network), transaction, fetchFn),
});

// Base Sepolia's and Solana devnet's USDC is test money: a faucet funds it, and a balance there is nothing an account's
// deletion strands.
export const TEST_NETWORKS: ReadonlySet<string> = new Set([`eip155:84532`, `solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1`]);
