import { randomBytes } from "node:crypto";
import { readSvmUsdcBalance } from "@intentic/sandbox-contract/protocol/solana/x402-svm-chain";
import { base58Decode, isSolanaAddress } from "@intentic/sandbox-contract/protocol/solana/x402-svm";
import { readUsdcBalance, SOLANA_USDC_NETWORKS, USDC_NETWORKS, type UsdcNetwork, type WalletUsdc, usdcNetworkOf } from "@intentic/sandbox-contract/x402";
import { parseJsonOr } from "@intentic/base/json";
import { z } from "zod";
import { mintMppAuthorization, mppEvmHeader, mppSettlement, mppSvmHeader, type MppTerms, mppUnsupported, readMpp, type SentRequest } from "./mpp.js";

// Parses a 402 challenge into one normalized quote and builds the retry's payment; pure protocol logic, no network,
// policy or keys.
// Two wire versions, one internal shape: v2 rides PAYMENT-REQUIRED/PAYMENT-SIGNATURE headers, v1 rides a JSON body and
// X-PAYMENT; internal types are v2-native, v1 is an adapter. (2026-12-21) A third dialect, MPP's `Payment` auth scheme,
// is read in mpp.ts: its challenges this wallet can pay join the quotes, after a v1 body's, and the rest are named.
// Only the exact scheme, only USDC: an EIP-3009 transferWithAuthorization settled by the merchant, so "amount ≤ cap"
// stays a fact, never an exchange-rate guess. (2026-12-21) On Solana the exact scheme is a transaction instead
// (specs/schemes/exact/scheme_exact_svm.md): one SPL TransferChecked the client signs and the facilitator, its fee
// payer, completes and sends; built in wallet-pay-svm.ts, carried here as `svm` on the quote.

// What a Solana requirement adds (its `extra`): the facilitator's fee payer, which the scheme requires and the
// transaction must name, the seller's memo where it sets one, and a blockhash to build on where it offers one.
export interface SvmTerms {
    readonly feePayer: string;
    readonly memo: string | undefined;
    readonly recentBlockhash: string | undefined;
}

// What every price states, whichever protocol carried it: what the policy check, the card and the signer read.
interface QuoteFacts {
    readonly url: string;
    readonly description: string | undefined;
    readonly network: string;
    readonly amountAtomic: bigint;
    readonly asset: string;
    readonly payTo: string;
    readonly maxTimeoutSeconds: number;
    readonly domainName: string;
    readonly domainVersion: string;
    // Present exactly where the requirement is on Solana.
    readonly svm?: SvmTerms | undefined;
}

// One payable x402 price normalized across wire versions. `requirement` and `resource` keep the server's objects
// verbatim, since the v2 retry must echo the accepted requirement exactly.
export interface X402Quote extends QuoteFacts {
    readonly x402Version: 1 | 2;
    readonly v1Network: string | undefined;
    readonly requirement: unknown;
    readonly resource: unknown;
    readonly mpp?: undefined;
}

// One payable MPP challenge (mpp.ts): the same facts, and the challenge its credential answers.
export interface MppQuote extends QuoteFacts {
    readonly mpp: MppTerms;
}

export type PaymentQuote = X402Quote | MppQuote;

export type ChallengeParse =
    // At least one payable quote, the caller picks the one matching the wallet's network and token; where the 402 carried
    // MPP challenges, `refused` says why each of the others is none.
    | { readonly kind: "quotes"; readonly quotes: readonly PaymentQuote[]; readonly refused?: readonly string[] }
    // A 402 in a dialect this wallet does not pay, said by name so the agent can relay something true.
    | { readonly kind: "unsupported"; readonly reason: string }
    // A 402 with nothing challenge-shaped on it, relayed as the plain refusal it is.
    | { readonly kind: "none" };

const asString = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined);

// A requirement's `extra` as the challenge carries it, unread: the EIP-712 domain on an EVM network, the SVM scheme's
// terms on Solana.
interface RequirementExtra {
    readonly name?: unknown;
    readonly version?: unknown;
    readonly feePayer?: unknown;
    readonly memo?: unknown;
    readonly recentBlockhash?: unknown;
}

// A blockhash is 32 bytes, base58; any other hint is ignored and the client reads its own, as the reference client does.
const SvmExtraSchema = z.object({
    feePayer: z.string().refine(isSolanaAddress),
    memo: z.string().optional(),
    recentBlockhash: z
        .string()
        .refine((hash) => hash.length <= 44 && base58Decode(hash)?.length === 32)
        .optional()
        .catch(undefined),
});

const isSolanaNetwork = (network: string): boolean => network.startsWith("solana:") || network === "solana" || network === "solana-devnet";

// A requirement's Solana terms: none where it is not on Solana; `false` where it is but names no usable fee payer,
// which leaves it unpayable.
const svmTermsOf = (network: string, extra: RequirementExtra | undefined): { readonly svm?: SvmTerms } | false => {
    if (!isSolanaNetwork(network)) {
        return {};
    }
    const parsed = SvmExtraSchema.safeParse(extra);
    return parsed.success ? { svm: { feePayer: parsed.data.feePayer, memo: parsed.data.memo, recentBlockhash: parsed.data.recentBlockhash } } : false;
};

const asAmount = (value: unknown): bigint | undefined => {
    if (typeof value !== "string" || !/^\d+$/.test(value)) {
        return undefined;
    }
    return BigInt(value);
};

// A requirement as either wire version carries it, every field unread: v2 states the price as `amount`, v1 as
// `maxAmountRequired`, and v1 adds the resource beside it.
interface RawRequirement {
    readonly scheme?: unknown;
    readonly network?: unknown;
    readonly amount?: unknown;
    readonly maxAmountRequired?: unknown;
    readonly asset?: unknown;
    readonly payTo?: unknown;
    readonly resource?: unknown;
    readonly description?: unknown;
    readonly maxTimeoutSeconds?: unknown;
    readonly extra?: RequirementExtra;
}

type ExactTerms = Pick<X402Quote, "amountAtomic" | "asset" | "payTo" | "maxTimeoutSeconds" | "domainName" | "domainVersion" | "svm">;

// The price an exact-scheme requirement states, read the same in both versions (the EIP-712 domain defaulting to what
// `known` names), or undefined where it is no exact-scheme price this module can state.
const exactTerms = (requirement: RawRequirement, price: "amount" | "maxAmountRequired", known: UsdcNetwork | undefined): ExactTerms | undefined => {
    const network = asString(requirement.network);
    const amountAtomic = asAmount(requirement[price]);
    const asset = asString(requirement.asset);
    const payTo = asString(requirement.payTo);
    if (requirement.scheme !== "exact" || network === undefined || amountAtomic === undefined || asset === undefined || payTo === undefined) {
        return undefined;
    }
    const terms = svmTermsOf(network, requirement.extra);
    if (terms === false) {
        return undefined;
    }
    return {
        amountAtomic,
        asset,
        payTo,
        maxTimeoutSeconds: typeof requirement.maxTimeoutSeconds === "number" ? requirement.maxTimeoutSeconds : 60,
        domainName: asString(requirement.extra?.name) ?? known?.domainName ?? "USDC",
        domainVersion: asString(requirement.extra?.version) ?? known?.domainVersion ?? "2",
        ...terms,
    };
};

// One v2 `accepts` entry → a quote, or nothing when it isn't an exact-scheme price this module can state.
const v2Quote = (resource: unknown, entry: unknown): X402Quote | undefined => {
    // SAFETY: every field is declared unknown and read through asString/asAmount or a schema before use.
    const requirement = entry as RawRequirement;
    const network = asString(requirement.network) ?? "";
    const known = usdcNetworkOf(network);
    const terms = exactTerms(requirement, "amount", known);
    if (terms === undefined) {
        return undefined;
    }
    // SAFETY: both fields are read through asString.
    const info = resource as { url?: unknown; description?: unknown } | undefined;
    return {
        x402Version: 2,
        url: asString(info?.url) ?? "",
        description: asString(info?.description),
        network,
        v1Network: known?.v1Network ?? SOLANA_USDC_NETWORKS.find((candidate) => candidate.network === network)?.v1Network,
        requirement: entry,
        resource: resource ?? null,
        ...terms,
    };
};

// One v1 `accepts` entry → the same quote; v1 spells the same fields differently: `maxAmountRequired` for price,
// `resource` as a bare URL, network as a name ("base") not CAIP-2.
const v1Quote = (entry: unknown): X402Quote | undefined => {
    // SAFETY: every field is declared unknown and read through asString/asAmount or a schema before use.
    const requirement = entry as RawRequirement;
    const v1Network = asString(requirement.network) ?? "";
    const known = USDC_NETWORKS.find((candidate) => candidate.v1Network === v1Network);
    const terms = exactTerms(requirement, "maxAmountRequired", known);
    if (terms === undefined) {
        return undefined;
    }
    return {
        x402Version: 1,
        url: asString(requirement.resource) ?? "",
        description: asString(requirement.description),
        network: known?.network ?? SOLANA_USDC_NETWORKS.find((candidate) => candidate.v1Network === v1Network)?.network ?? v1Network,
        v1Network,
        requirement: entry,
        resource: null,
        ...terms,
    };
};

const decodeBase64Json = (value: string): unknown => parseJsonOr(Buffer.from(value, "base64").toString("utf8"), undefined);

// A v1 challenge's quotes, where the 402's body is one; undefined where it is not.
const v1QuotesOf = (body: string): readonly X402Quote[] | undefined => {
    try {
        const decoded = JSON.parse(body) as { x402Version?: unknown; accepts?: unknown };
        return decoded.x402Version === 1 && Array.isArray(decoded.accepts) ? decoded.accepts.map(v1Quote).filter((quote) => quote !== undefined) : undefined;
    } catch {
        // Not JSON, a plain 402 with prose.
        return undefined;
    }
};

const NO_EXACT_PRICE = "the endpoint's x402 challenge offers no exact-scheme price";

// `sent` is the request the paid retry repeats and the moment the 402 is read, which an MPP challenge's `digest` and
// `expires` are checked against.
export const parseChallenge = (url: string, headers: Headers, body: string, sent: SentRequest = { body: undefined, nowMs: Date.now() }): ChallengeParse => {
    // v2: the whole challenge rides one response header, base64-encoded.
    const v2Header = headers.get("payment-required");
    if (v2Header !== null) {
        const decoded = decodeBase64Json(v2Header) as { x402Version?: unknown; resource?: unknown; accepts?: unknown } | undefined;
        if (decoded?.x402Version === 2 && Array.isArray(decoded.accepts)) {
            const quotes = decoded.accepts.map((entry) => v2Quote(decoded.resource, entry)).filter((quote) => quote !== undefined);
            return quotes.length > 0 ? { kind: "quotes", quotes } : { kind: "unsupported", reason: NO_EXACT_PRICE };
        }
    }
    // v1: the challenge is the 402's JSON body.
    const v1 = v1QuotesOf(body);
    // MPP: the `Payment` challenges in WWW-Authenticate, after a v1 body's prices where it has both; a 402 whose every
    // challenge is one this wallet cannot pay is refused with each one's reason.
    const mpp = readMpp(headers.get("www-authenticate"), url, sent);
    if (mpp.offered) {
        const quotes = [...(v1 ?? []), ...mpp.quotes];
        return quotes.length > 0 ? { kind: "quotes", quotes, refused: mpp.refusals } : { kind: "unsupported", reason: mppUnsupported(mpp.refusals) };
    }
    if (v1 !== undefined) {
        return v1.length > 0 ? { kind: "quotes", quotes: v1 } : { kind: "unsupported", reason: NO_EXACT_PRICE };
    }
    return { kind: "none" };
};

// The EIP-3009 authorization the platform signs: one transfer of `value` to the challenge's payTo, capped at a 300s
// window. The 32-byte nonce is the replay guard the token contract burns on settlement: random for x402, bound to the
// challenge for MPP (mpp.ts `mintMppAuthorization`). Times and value are decimal strings.
export interface TransferAuthorization {
    readonly from: string;
    readonly to: string;
    readonly value: string;
    readonly validAfter: string;
    readonly validBefore: string;
    readonly nonce: string;
}

const VALIDITY_CAP_S = 300;
// Starts a minute in the past so a merchant clock running slightly behind still accepts it.
const CLOCK_SKEW_S = 60;

export const mintAuthorization = (quote: PaymentQuote, from: string, nowMs: number): TransferAuthorization => {
    if (quote.mpp !== undefined) {
        return mintMppAuthorization(quote, from, nowMs);
    }
    const nowS = Math.floor(nowMs / 1000);
    return {
        from,
        to: quote.payTo,
        value: quote.amountAtomic.toString(),
        validAfter: String(nowS - CLOCK_SKEW_S),
        validBefore: String(nowS + Math.min(Math.max(quote.maxTimeoutSeconds, 10), VALIDITY_CAP_S)),
        nonce: `0x${randomBytes(32).toString("hex")}`,
    };
};

export interface PaymentHeader {
    readonly name: string;
    readonly value: string;
}

// The retry's payment header in the challenge's own wire version: v2 echoes the requirement/resource verbatim in
// PAYMENT-SIGNATURE; v1 wraps the payload in X-PAYMENT; an MPP challenge is answered with its credential (mpp.ts).
const headerOf = (
    quote: X402Quote,
    payload: { readonly signature: string; readonly authorization: TransferAuthorization } | { readonly transaction: string },
): PaymentHeader => {
    if (quote.x402Version === 2) {
        const body = { x402Version: 2, resource: quote.resource, accepted: quote.requirement, payload };
        return { name: "PAYMENT-SIGNATURE", value: Buffer.from(JSON.stringify(body)).toString("base64") };
    }
    const body = { x402Version: 1, scheme: "exact", network: quote.v1Network ?? quote.network, payload };
    return { name: "X-PAYMENT", value: Buffer.from(JSON.stringify(body)).toString("base64") };
};

export const paymentHeader = (quote: PaymentQuote, authorization: TransferAuthorization, signature: string): PaymentHeader =>
    quote.mpp === undefined ? headerOf(quote, { signature, authorization }) : mppEvmHeader(quote, authorization, signature);

// A Solana payment's header: the payload is the transaction, base64, signed by `payer` and waiting on the fee payer.
export const svmPaymentHeader = (quote: PaymentQuote, transaction: string, payer?: string): PaymentHeader =>
    quote.mpp === undefined ? headerOf(quote, { transaction }) : mppSvmHeader(quote, transaction, payer);

// The settlement the server reports (v2 PAYMENT-RESPONSE / v1 X-PAYMENT-RESPONSE, or MPP's receipt, mpp.ts
// `mppSettlement`): success, the transaction hash, and a failure reason. Absent header means undefined; the caller
// falls back to the HTTP status.
export interface Settlement {
    readonly success: boolean;
    readonly transaction: string | undefined;
    readonly network: string | undefined;
    readonly errorReason: string | undefined;
}

export const parseSettlement = (headers: Headers): Settlement | undefined => {
    const raw = headers.get("payment-response") ?? headers.get("x-payment-response");
    if (raw === null) {
        return undefined;
    }
    const decoded = decodeBase64Json(raw) as { success?: unknown; transaction?: unknown; network?: unknown; errorReason?: unknown } | undefined;
    if (decoded === undefined || typeof decoded.success !== "boolean") {
        return undefined;
    }
    return {
        success: decoded.success,
        transaction: asString(decoded.transaction),
        network: asString(decoded.network),
        errorReason: asString(decoded.errorReason),
    };
};

/** What the endpoint said of a paid retry in the quote's own protocol; undefined where it said nothing. */
export const settlementOf = (quote: PaymentQuote, status: number, headers: Headers, body: string): Settlement | undefined =>
    quote.mpp === undefined ? parseSettlement(headers) : mppSettlement(quote, status, headers, body);

// Live USDC balance off the chain's public RPC (the contract's `readUsdcBalance`, one hand-built eth_call, or on Solana
// the wallet's token accounts for the mint, keeping chain SDKs out of the daemon). Undefined on any failure; a nicety
// for a status card, never something a payment path waits on.
export const usdcBalance = async (network: WalletUsdc, address: string, fetchFn: typeof fetch = fetch): Promise<bigint | undefined> => {
    const signal = AbortSignal.timeout(5000);
    const read = network.family === "evm" ? readUsdcBalance(network, address, fetchFn, signal) : readSvmUsdcBalance(network, address, fetchFn, signal);
    return read.catch(() => undefined);
};
