import type { UsdcNetwork } from "@intentic/sandbox-contract/x402";
import { z } from "zod";
import type { Config } from "../config.js";
import { cdpCustody } from "./wallet-cdp.js";

// Signing keys live with a custody provider: the platform holds only an API credential, never a key, so neither the
// sandbox nor a database leak can reach one. Every call names one member's own wallet, never a pool, which keeps this an
// instruction channel, not money transmission. Two providers (2026-12-21), chosen by WALLET_CUSTODY_PROVIDER: `generic`,
// a CDP/Circle-shaped HTTP gateway below (EVM only), and `cdp`, Coinbase CDP Server Wallet v2 (wallet-cdp.ts), which
// also holds Solana accounts.

export interface CustodyWallet {
    readonly id: string;
    readonly address: string;
}

// One EIP-3009 transferWithAuthorization's fields, decimal strings and a bytes32 hex nonce.
export interface TransferAuthorization {
    readonly from: string;
    readonly to: string;
    readonly value: string;
    readonly validAfter: string;
    readonly validBefore: string;
    readonly nonce: string;
}

// EIP-712 typed data for an EIP-3009 transferWithAuthorization, built by the caller from the sandbox's relayed
// challenge; the provider signs exactly this and returns a 65-byte signature.
export interface TypedData {
    readonly domain: { readonly name: string; readonly version: string; readonly chainId: number; readonly verifyingContract: string };
    readonly primaryType: "TransferWithAuthorization";
    readonly types: { readonly TransferWithAuthorization: readonly { readonly name: string; readonly type: string }[] };
    readonly message: TransferAuthorization;
}

// The typed data USDC checks a transferWithAuthorization against: name and version off the token's own domain (an x402
// challenge's `extra`, or the platform's table), chain and contract only ever from the platform's table, so no caller
// can redirect a signature to another chain or token.
export const transferTypedData = (known: UsdcNetwork, domain: { readonly name: string; readonly version: string }, message: TransferAuthorization): TypedData => ({
    domain: { name: domain.name, version: domain.version, chainId: known.chainId, verifyingContract: known.asset },
    primaryType: `TransferWithAuthorization`,
    types: {
        TransferWithAuthorization: [
            { name: `from`, type: `address` },
            { name: `to`, type: `address` },
            { name: `value`, type: `uint256` },
            { name: `validAfter`, type: `uint256` },
            { name: `validBefore`, type: `uint256` },
            { name: `nonce`, type: `bytes32` },
        ],
    },
    message: { ...message },
});

export interface CustodyGateway {
    readonly provider: `generic` | `cdp`;
    // Creates or returns this member's wallet on `network`; idempotent by `reference`, the member+network's own id.
    readonly wallet: (reference: string, network: string) => Promise<CustodyWallet>;
    // `idempotencyKey` names the act (a payment's id), so a retried call signs once where the provider honours it.
    readonly signTypedData: (walletId: string, typedData: TypedData, idempotencyKey?: string) => Promise<string>;
    // (2026-12-21) Signs a Solana transaction (base64) with the wallet's key and answers it with that signature in its
    // slot. The provider checks nothing in it: the caller has (sandbox-contract protocol/solana/x402-svm.ts
    // `checkSvmPayment`).
    // Absent where the provider holds no Solana accounts (the generic gateway), which refuses Solana wallets.
    readonly signSolanaTransaction?: (walletId: string, network: string, transaction: string, idempotencyKey?: string) => Promise<string>;
    // (2026-12-21) The address of the platform's own Solana account that pays a withdrawal's fee (and the rent of a
    // recipient's new USDC account), signing as its fee payer through `signSolanaTransaction`; absent where the provider
    // has none (the generic gateway, or CDP_SOLANA_RELAYER_NAME empty), which refuses Solana withdrawals.
    readonly solanaFeePayer?: () => Promise<string>;
    // Puts a signed transferWithAuthorization on chain with the platform paying its gas, and answers the transaction's
    // hash; absent where the provider has no way to (the generic gateway), which refuses withdrawals.
    readonly submitAuthorization?: (network: UsdcNetwork, authorization: TransferAuthorization, signature: string, idempotencyKey: string) => Promise<string>;
}

export const walletEnabled = (config: Config): boolean =>
    config.wallet.custodyProvider === `cdp`
        ? config.cdp.apiKeyId !== `` && config.cdp.apiKeySecret !== `` && config.cdp.walletSecret !== ``
        : config.wallet.custodyUrl !== `` && config.wallet.custodyKey !== ``;

const GenericWalletSchema = z.object({ id: z.string().min(1), address: z.string().regex(/^0x[0-9a-fA-F]{40}$/) });
const SignatureSchema = z.object({ signature: z.string().regex(/^0x[0-9a-fA-F]{130}$/) });

// The generic gateway's two requests: a wallet by reference, and typed data to sign.
type GenericRequest = { readonly reference: string; readonly network: string } | { readonly typedData: TypedData };

const call = async (config: Config, fetchFn: typeof fetch, path: string, body: GenericRequest): Promise<string> => {
    const response = await fetchFn(new URL(path, config.wallet.custodyUrl), {
        method: `POST`,
        headers: { "content-type": `application/json`, authorization: `Bearer ${config.wallet.custodyKey}` },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(20_000),
    });
    const text = await response.text();
    if (!response.ok) {
        // Provider's own words, bounded: a refusal is already written for a human; rewriting it would blur who said it.
        throw new Error(`the custody provider refused (${response.status}): ${text.slice(0, 300)}`);
    }
    return text;
};

// The provider's answer read against what this call needs; a body that is not JSON or not that is one sentence.
const answerOf = <T>(schema: z.ZodType<T>, text: string, what: string): T => {
    let parsed: z.ZodSafeParseResult<T>;
    try {
        parsed = schema.safeParse(JSON.parse(text));
    } catch {
        throw new Error(`the custody provider's answer was not JSON`);
    }
    if (!parsed.success) {
        throw new Error(`the custody provider returned no usable ${what}`);
    }
    return parsed.data;
};

const genericCustody = (config: Config, fetchFn: typeof fetch = fetch): CustodyGateway => ({
    provider: `generic`,
    wallet: async (reference, network) => answerOf(GenericWalletSchema, await call(config, fetchFn, `/v1/wallets`, { reference, network }), `wallet`),
    signTypedData: async (walletId, typedData) =>
        answerOf(SignatureSchema, await call(config, fetchFn, `/v1/wallets/${encodeURIComponent(walletId)}/sign-typed-data`, { typedData }), `signature`).signature,
});

export const custodyGateway = (config: Config, fetchFn: typeof fetch = fetch): CustodyGateway =>
    config.wallet.custodyProvider === `cdp` ? cdpCustody(config, fetchFn) : genericCustody(config, fetchFn);
