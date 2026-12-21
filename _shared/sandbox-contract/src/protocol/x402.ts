import { z } from "zod";

// The money side of x402 every tier states alike: which USDC contracts a payment may move, and dollars as atomic units.

// One chain's USDC: token contract, EIP-712 domain defaults, explorer; an asset not on the list below is refused.
export interface UsdcNetwork {
    // The signing family: an EVM chain pays by an EIP-3009 authorization; Solana's table is below.
    readonly family: "evm";
    // CAIP-2 ("eip155:8453"), the v2 vocabulary and the wallet config's.
    readonly network: string;
    // How v1 challenges spell the same chain ("base"), matched on parse, echoed on the v1 retry header.
    readonly v1Network: string;
    readonly chainId: number;
    readonly asset: string;
    // EIP-712 domain fallbacks; `extra.{name,version}` on the challenge wins when present.
    readonly domainName: string;
    readonly domainVersion: string;
    readonly label: string;
    readonly explorer: string;
    readonly rpc: string;
}

export const USDC_NETWORKS: readonly UsdcNetwork[] = [
    {
        family: "evm",
        network: "eip155:8453",
        v1Network: "base",
        chainId: 8453,
        asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
        domainName: "USD Coin",
        domainVersion: "2",
        label: "Base",
        explorer: "https://basescan.org/tx/",
        rpc: "https://mainnet.base.org",
    },
    {
        family: "evm",
        network: "eip155:84532",
        v1Network: "base-sepolia",
        chainId: 84532,
        asset: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
        domainName: "USDC",
        domainVersion: "2",
        label: "Base Sepolia (test)",
        explorer: "https://sepolia.basescan.org/tx/",
        rpc: "https://sepolia.base.org",
    },
];

export const usdcNetworkOf = (network: string): UsdcNetwork | undefined => USDC_NETWORKS.find((entry) => entry.network === network);

/* (2026-12-21) USDC ON SOLANA: the same dollars as an SPL token, a mint rather than a contract. x402's `exact` scheme
 * there is one SPL TransferChecked the client signs and the endpoint's sponsor pays the fee for and settles
 * (protocol/solana/x402-svm.ts). CAIP-2 names a Solana cluster by the first 32 characters of its genesis hash. */
export interface SolanaUsdcNetwork {
    readonly family: "svm";
    readonly network: string;
    // x402 v1's name for the cluster ("solana", "solana-devnet").
    readonly v1Network: string;
    // The USDC mint, base58; Circle's own on each cluster.
    readonly asset: string;
    // The mint's decimals, which a TransferChecked states and the token program checks.
    readonly decimals: number;
    readonly label: string;
    // A transaction's page is the explorer, the signature, then the query naming the cluster.
    readonly explorer: string;
    readonly explorerQuery: string;
    readonly rpc: string;
}

export const SOLANA_USDC_NETWORKS: readonly SolanaUsdcNetwork[] = [
    {
        family: "svm",
        network: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
        v1Network: "solana",
        asset: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
        decimals: 6,
        label: "Solana",
        explorer: "https://explorer.solana.com/tx/",
        explorerQuery: "",
        rpc: "https://api.mainnet-beta.solana.com",
    },
    {
        family: "svm",
        network: "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1",
        v1Network: "solana-devnet",
        asset: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
        decimals: 6,
        label: "Solana Devnet (test)",
        explorer: "https://explorer.solana.com/tx/",
        explorerQuery: "?cluster=devnet",
        rpc: "https://api.devnet.solana.com",
    },
];

export const solanaUsdcNetworkOf = (network: string): SolanaUsdcNetwork | undefined => SOLANA_USDC_NETWORKS.find((entry) => entry.network === network);

// Every network the wallet holds USDC on, either family: what a reader that only names, links or matches an asset needs.
export type WalletUsdc = UsdcNetwork | SolanaUsdcNetwork;
export const WALLET_USDC: readonly WalletUsdc[] = [...USDC_NETWORKS, ...SOLANA_USDC_NETWORKS];
export const walletUsdcOf = (network: string): WalletUsdc | undefined => WALLET_USDC.find((entry) => entry.network === network);

const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const SOLANA_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const EVM_TRANSACTION = /^0x[0-9a-fA-F]{64}$/;
// A Solana signature is 64 bytes, 86 to 88 base58 digits (fewer only for one with leading zero bytes).
const SOLANA_TRANSACTION = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/;

// Whether `address` is spelled as an account on this network's family: 0x and 40 hex digits, or base58 of 32 bytes.
export const isWalletAddress = (usdc: WalletUsdc, address: string): boolean => (usdc.family === "evm" ? EVM_ADDRESS : SOLANA_ADDRESS).test(address);

// Whether `transaction` is spelled as a transaction id on this family: an EVM hash, or a Solana signature.
export const isWalletTransaction = (usdc: WalletUsdc, transaction: string): boolean =>
    (usdc.family === "evm" ? EVM_TRANSACTION : SOLANA_TRANSACTION).test(transaction);

// A transaction's page on the network's explorer, or undefined where the network or the id is not one it shows.
export const explorerTransactionUrl = (network: string, transaction: string | undefined): string | undefined => {
    const usdc = walletUsdcOf(network);
    if (usdc === undefined || transaction === undefined || !isWalletTransaction(usdc, transaction)) {
        return undefined;
    }
    return usdc.family === "evm" ? `${usdc.explorer}${transaction}` : `${usdc.explorer}${transaction}${usdc.explorerQuery}`;
};

// Every amount is a bigint of atomic units, never a float; USD strings ("1.50") are the display and policy vocabulary.
export const USDC_DECIMALS = 6n;
const ATOMIC_PER_USD = 10n ** USDC_DECIMALS;

// Digits past the sixth decimal are cut, not rounded: a price is never read as more than was written.
export const usdToAtomic = (usd: string): bigint => {
    const [whole, fraction = ""] = usd.split(".");
    return BigInt(whole || "0") * ATOMIC_PER_USD + BigInt(fraction.padEnd(6, "0").slice(0, 6) || "0");
};

// At least cents ("1.50"), and every non-zero atomic digit after them ("0.000001").
export const atomicToUsd = (atomic: bigint): string => {
    const whole = atomic / ATOMIC_PER_USD;
    const fraction = (atomic % ATOMIC_PER_USD).toString().padStart(6, "0").replace(/0+$/, "");
    return fraction === "" ? `${whole}.00` : `${whole}.${fraction.padEnd(2, "0")}`;
};

// One spelling per amount ("1.5", "1.50" and "01.500000" are all "1.50"), so two sides comparing a stated price compare
// the same text.
export const normalizeUsd = (usd: string): string => atomicToUsd(usdToAtomic(usd));

/* READING THE CHAIN. What a signed authorization became is the token contract's to say, not the endpoint's: an endpoint
 * that answers 500 may still have settled the authorization, and one that never answers may settle it later, until it
 * expires. Both sides (the daemon's reconcile, the platform's) ask the contract itself, over plain JSON-RPC. */

// FiatTokenV2 `authorizationState(address authorizer, bytes32 nonce) returns (bool)`: true once the nonce was used
// (settled) or cancelled, false while it may still be settled. `balanceOf(address) returns (uint256)`.
export const AUTHORIZATION_STATE_SELECTOR = "0xe94a0102";
export const BALANCE_OF_SELECTOR = "0x70a08231";

const word = (hex: string): string => hex.replace(/^0x/, "").toLowerCase().padStart(64, "0");

export const authorizationStateCallData = (authorizer: string, nonce: string): string =>
    `${AUTHORIZATION_STATE_SELECTOR}${word(authorizer)}${word(nonce)}`;
export const balanceOfCallData = (owner: string): string => `${BALANCE_OF_SELECTOR}${word(owner)}`;

const RpcAnswerSchema = z.object({
    result: z
        .string()
        .regex(/^0x[0-9a-fA-F]*$/)
        .optional(),
    error: z.object({ message: z.string().optional() }).optional(),
});

const ethCall = async (rpc: string, to: string, data: string, fetchFn: typeof fetch, signal?: AbortSignal): Promise<string> => {
    const response = await fetchFn(rpc, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_call", params: [{ to, data }, "latest"] }),
        signal: signal ?? AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
        throw new Error(`the chain's RPC answered ${response.status}`);
    }
    const answer = RpcAnswerSchema.safeParse(await response.json());
    if (!answer.success || answer.data.result === undefined) {
        const said = answer.success ? answer.data.error?.message : undefined;
        throw new Error(`the chain's RPC gave no result${said === undefined ? "" : `: ${said}`}`);
    }
    return answer.data.result;
};

// Whether `nonce` of `authorizer` is spent on `network`'s USDC: a settled payment (or a cancelled authorization).
export const readAuthorizationUsed = async (
    network: UsdcNetwork,
    authorizer: string,
    nonce: string,
    fetchFn: typeof fetch = fetch,
    signal?: AbortSignal,
): Promise<boolean> => BigInt(await ethCall(network.rpc, network.asset, authorizationStateCallData(authorizer, nonce), fetchFn, signal)) !== 0n;

// The USDC balance of `owner` on `network`, atomic units.
export const readUsdcBalance = async (network: UsdcNetwork, owner: string, fetchFn: typeof fetch = fetch, signal?: AbortSignal): Promise<bigint> => {
    const result = await ethCall(network.rpc, network.asset, balanceOfCallData(owner), fetchFn, signal);
    return result === "0x" ? 0n : BigInt(result);
};
