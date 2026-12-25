import { createHash } from "node:crypto";
import {
    credentialFieldOf,
    type JsonObject,
    type MppChallenge,
    type MppChallengeRead,
    mppChallengesOf,
    mppCredential,
    mppProblemOf,
    parseMppReceipt,
    usdcEvmNonce,
} from "@intentic/sandbox-contract/protocol/mpp/payment-auth";
import { base58Decode, isSolanaAddress, MAX_MEMO_BYTES, TOKEN_PROGRAM } from "@intentic/sandbox-contract/protocol/solana/x402-svm";
import { isWalletTransaction, SOLANA_USDC_NETWORKS, USDC_NETWORKS, walletUsdcOf } from "@intentic/sandbox-contract/x402";
import { z } from "zod";
import type { MppQuote, PaymentHeader, Settlement, SvmTerms, TransferAuthorization } from "./x402.js";

/* MPP CHALLENGES AS PRICES THIS WALLET CAN PAY (2026-12-21). The Machine Payments Protocol (https://paymentauth.org) is the
 * `Payment` HTTP auth scheme: a 402 names one or more methods, each with its own request and proof (sandbox-contract
 * protocol/mpp/payment-auth.ts reads the wire). This wallet holds USDC on Base or on Solana under the platform's
 * custody, so it pays the `charge` intent of exactly the methods whose proof that custody already signs:
 *   - `usdc` (https://paymentauth.org/draft-usdc-charge-00.html), its `evm` profile: an EIP-3009 authorization of native
 *     USDC whose nonce is bound to the challenge, the same signature an x402 payment on Base is; and its `solana` profile,
 *     the `solana` method's pull mode on Circle's mint;
 *   - `solana` (https://paymentauth.org/draft-solana-charge-00.html), pull mode where the endpoint pays the fee: one SPL
 *     TransferChecked the wallet signs as authority, the transaction an x402 payment on Solana is.
 * Every other method, and every other intent, is refused by name with what it would take. Pure: no network, policy or
 * keys; the gate (payment-offer.ts) holds these quotes to the same caps, lists, approvals and ledger as x402's. */

// What an MPP price carries beside the common quote: the challenge to echo, how its proof is made and where it is sent.
export interface MppTerms {
    readonly challenge: MppChallenge;
    readonly method: "usdc" | "solana";
    // The field the credential goes in: the challenge's `header`, else Authorization.
    readonly field: "Authorization" | "Payment-Authorization";
    // The request's exact bytes, which the `usdc` EVM nonce hashes.
    readonly requestBytes: Uint8Array;
    // When the challenge stops being answerable, where it says.
    readonly expiresAtMs: number | undefined;
    // The EVM chain an authorization is for; undefined on Solana.
    readonly chainId: number | undefined;
}

// The request a paid retry repeats, which a `digest` binds the challenge to, and the moment it is read at.
export interface SentRequest {
    readonly body: string | undefined;
    readonly nowMs: number;
}

// Every Payment challenge a 402 carried: the ones this wallet can pay as quotes, the rest with why not.
export interface MppRead {
    readonly offered: boolean;
    readonly quotes: readonly MppQuote[];
    readonly refusals: readonly string[];
}

// How long an authorization may be valid for, at most, whichever protocol asked for it.
export const VALIDITY_CAP_S = 300;
// Starts a minute in the past so a merchant clock running slightly behind still accepts it.
export const CLOCK_SKEW_S = 60;

// The methods this wallet cannot pay, and what each would take. Anything unlisted is a method it does not know.
const OTHER_METHODS = new Map([
    ["evm", "its draft (draft-evm-charge-00) binds the EIP-3009 nonce as keccak256(abi.encodePacked(id, realm)) while its reference SDKs (mppx, pympp) hash JSON.stringify([id, realm]), " +
        "so a signature could be refused after it left; this wallet pays USDC on Base through the `usdc` method"],
    ["tempo", "it settles in TIP-20 tokens on the Tempo chain, where this wallet holds nothing"],
    ["stripe", "it charges a Stripe Shared Payment Token drawn on a card, and this wallet holds USDC, not a card"],
    ["card", "it charges a card network token issued through a card enabler, and this wallet holds USDC, not a card"],
    ["lightning", "it settles over Bitcoin's Lightning Network, where this wallet holds nothing"],
    ["stellar", "it settles on Stellar, where this wallet holds nothing"],
    ["xrpl", "it settles on the XRP Ledger, where this wallet holds nothing"],
    ["hedera", "it settles on Hedera, where this wallet holds nothing"],
    ["nearintents", "it settles through NEAR Intents, where this wallet holds nothing"],
]);

// The shared fields of a `charge` request (draft-payment-intent-charge-00 §5.1), read loosely: a field of the wrong type
// is one not given, and the checks below say which is missing.
const ChargeRequestSchema = z.object({
    amount: z.string().optional().catch(undefined),
    currency: z.string().optional().catch(undefined),
    recipient: z.string().optional().catch(undefined),
    description: z.string().optional().catch(undefined),
    externalId: z.string().optional().catch(undefined),
    methodDetails: z.record(z.string(), z.json()).optional().catch(undefined),
});
type ChargeRequest = z.infer<typeof ChargeRequestSchema>;

const EvmDetailsSchema = z.object({
    chainId: z.number().int().positive().optional().catch(undefined),
    decimals: z.number().optional().catch(undefined),
    credentialTypes: z.array(z.string()).optional().catch(undefined),
    splits: z.array(z.json()).optional().catch(undefined),
});

const SolanaDetailsSchema = z.object({
    network: z.string().optional().catch(undefined),
    decimals: z.number().optional().catch(undefined),
    tokenProgram: z.string().optional().catch(undefined),
    feePayer: z.boolean().optional().catch(undefined),
    feePayerKey: z.string().optional().catch(undefined),
    recentBlockhash: z.string().optional().catch(undefined),
    splits: z.array(z.json()).optional().catch(undefined),
    confidential: z.boolean().optional().catch(undefined),
});
type SolanaDetails = z.infer<typeof SolanaDetailsSchema>;

// The `usdc` method's profile switch: one of four, with exactly its own details object (draft-usdc-charge-00 §6.2).
const UsdcDetailsSchema = z.object({
    type: z.string().optional().catch(undefined),
    evm: EvmDetailsSchema.optional().catch(undefined),
    solana: SolanaDetailsSchema.optional().catch(undefined),
    stacks: z.json().optional(),
    gateway: z.json().optional(),
});

const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const AMOUNT = /^\d{1,30}$/;

// A price as the challenge states it, positive and whole, or undefined.
const amountOf = (amount: string | undefined): bigint | undefined => {
    const value = amount !== undefined && AMOUNT.test(amount) ? BigInt(amount) : 0n;
    return value > 0n ? value : undefined;
};

// What a profile adds to the common quote.
interface Priced {
    readonly network: string;
    readonly asset: string;
    readonly payTo: string;
    readonly amountAtomic: bigint;
    readonly chainId: number | undefined;
    readonly svm: SvmTerms | undefined;
}

type Reading = Priced | { readonly refusal: string };

const refuse = (refusal: string): Reading => ({ refusal });

// The common fields every on-chain profile needs: an amount, a token, a recipient in the family's spelling.
const sharedRefusal = (request: ChargeRequest, address: (value: string) => boolean): string | undefined => {
    if (amountOf(request.amount) === undefined) {
        return "its request states no positive amount";
    }
    if (request.currency === undefined || !address(request.currency)) {
        return "its request names no token this wallet can read";
    }
    return request.recipient === undefined || !address(request.recipient) ? "its request names no recipient this wallet can read" : undefined;
};

// `usdc` on an EVM chain: an EIP-3009 authorization of native USDC (draft-usdc-charge-00 §6.3).
const usdcEvm = (request: ChargeRequest, details: z.infer<typeof EvmDetailsSchema> | undefined): Reading => {
    const shared = sharedRefusal(request, (value) => EVM_ADDRESS.test(value));
    if (shared !== undefined || details === undefined) {
        return refuse(shared ?? "its request carries no `evm` details");
    }
    if (details.chainId === undefined || details.decimals !== 6) {
        return refuse("its `evm` details name no chain, or decimals other than USDC's 6");
    }
    if (details.credentialTypes !== undefined && !details.credentialTypes.includes("authorization")) {
        return refuse("it does not accept an EIP-3009 authorization, the one proof this wallet's signer makes on an EVM chain");
    }
    if (details.splits !== undefined && details.splits.length > 0) {
        return refuse("it splits the price between several recipients, and this wallet's signer authorizes one transfer to one recipient");
    }
    return {
        network: `eip155:${details.chainId}`,
        asset: request.currency ?? "",
        payTo: request.recipient ?? "",
        amountAtomic: amountOf(request.amount) ?? 0n,
        chainId: details.chainId,
        svm: undefined,
    };
};

// A Solana cluster as MPP names it (`mainnet` when unsaid), as this wallet's CAIP-2 network, or undefined.
const solanaNetworkOf = (cluster: string | undefined): string | undefined => {
    const v1 = { mainnet: "solana", devnet: "solana-devnet" }[cluster ?? "mainnet"];
    return SOLANA_USDC_NETWORKS.find((network) => network.v1Network === v1)?.network;
};

// A blockhash hint is 32 bytes of base58; anything else is ignored and the wallet reads its own.
export const blockhashOf = (hint: string | undefined): string | undefined => (hint !== undefined && hint.length <= 44 && base58Decode(hint)?.length === 32 ? hint : undefined);

// The memo a transfer carries: the merchant's reference, which clients SHOULD write (draft-solana-charge-00 §5) and
// servers MAY check, else none here and a random one where the transaction is built, as for x402, so two payments are
// never the same bytes.
const memoOf = (externalId: string | undefined): string | undefined => (externalId === "" ? undefined : externalId);

// What a Solana transfer would have to be that this wallet's signer does not sign, or undefined: a confidential one,
// several legs, a memo past the platform's 256 bytes, a fee left to the payer.
const transferRefusal = (request: ChargeRequest, details: SolanaDetails): string | undefined => {
    if (details.confidential === true) {
        return "it asks for a Token-2022 confidential transfer, which this wallet's signer does not make";
    }
    if (details.splits !== undefined && details.splits.length > 0) {
        return "it splits the price between several recipients, and this wallet's signer signs one transfer to one recipient";
    }
    if (request.externalId !== undefined && Buffer.byteLength(request.externalId) > MAX_MEMO_BYTES) {
        return `its order reference (externalId) is longer than the ${MAX_MEMO_BYTES}-byte memo this wallet's signer writes`;
    }
    return details.feePayer !== true || details.feePayerKey === undefined || !isSolanaAddress(details.feePayerKey)
        ? "it leaves Solana's network fee to the payer, and this wallet holds no SOL: it pays Solana charges whose endpoint sponsors the fee"
        : undefined;
};

// Why the token is not the USDC this wallet holds, or undefined. Left unnamed, the token program is the mint account's
// owner, which the `solana` method has the client read off the chain and never assume (§5); Circle's USDC mints, the
// only tokens this wallet pays, are the SPL Token program's. `usdc` names it always.
const tokenRefusal = (request: ChargeRequest, details: SolanaDetails, usdcProfile: boolean): string | undefined => {
    const knownMint = SOLANA_USDC_NETWORKS.some((network) => network.asset === request.currency);
    const tokenProgram = details.tokenProgram ?? (!usdcProfile && knownMint ? TOKEN_PROGRAM : undefined);
    return tokenProgram !== TOKEN_PROGRAM || details.decimals !== 6 ? "its token is not on the SPL Token program at 6 decimals, the USDC this wallet holds" : undefined;
};

// Pull mode on Solana (draft-solana-charge-00 §8.1, §9.1): one TransferChecked this wallet signs as authority, the fee and
// the send the endpoint's, which is the only shape the platform signs. `usdc` narrows it to Circle's mint on the legacy
// token program.
const solanaPull = (request: ChargeRequest, given: SolanaDetails | undefined, usdcProfile: boolean): Reading => {
    const details = given ?? {};
    const refusal =
        (request.currency === "sol" ? "it charges native SOL, and this wallet holds USDC" : undefined) ??
        sharedRefusal(request, isSolanaAddress) ??
        transferRefusal(request, details) ??
        tokenRefusal(request, details, usdcProfile);
    const network = solanaNetworkOf(details.network);
    const feePayer = details.feePayerKey;
    if (refusal !== undefined || network === undefined || feePayer === undefined) {
        return refuse(refusal ?? `it settles on a Solana cluster this wallet does not use (${(details.network ?? "").slice(0, 40)})`);
    }
    return {
        network,
        asset: request.currency ?? "",
        payTo: request.recipient ?? "",
        amountAtomic: amountOf(request.amount) ?? 0n,
        chainId: undefined,
        svm: { feePayer, memo: memoOf(request.externalId), recentBlockhash: blockhashOf(details.recentBlockhash) },
    };
};

// The `usdc` method: its profile picked by `methodDetails.type`, with exactly its own details object present.
const usdcOf = (request: ChargeRequest): Reading => {
    const details = UsdcDetailsSchema.safeParse(request.methodDetails ?? {});
    const profile = details.success ? details.data.type : undefined;
    const present = details.success ? (["evm", "solana", "stacks", "gateway"] as const).filter((name) => details.data[name] !== undefined) : [];
    if (profile === undefined || present.length !== 1 || present[0] !== profile) {
        return refuse("its request names no single USDC profile (`methodDetails.type` with its one details object)");
    }
    if (profile === "evm") {
        return usdcEvm(request, details.data?.evm);
    }
    if (profile === "solana") {
        return solanaPull(request, details.data?.solana, true);
    }
    return refuse(
        profile === "stacks"
            ? "it charges USDCx on Stacks, where this wallet holds nothing"
            : "it charges through a Circle Gateway transfer, which draws on a Gateway balance this wallet does not hold",
    );
};

// RFC 9530 digests this wallet can check, by their names in a `digest` param.
const DIGESTS = new Map([
    ["sha-256", "sha256"],
    ["sha-512", "sha512"],
]);

// Whether a challenge's `digest` (RFC 9530, `sha-256=:base64:`) matches the body the paid retry repeats: undefined where
// it names no algorithm this wallet computes.
const digestMatches = (digest: string, body: string | undefined): boolean | undefined => {
    const checked = digest.split(",").flatMap((entry) => {
        const match = /^\s*([a-z0-9-]+)\s*=\s*:([A-Za-z0-9+/=]*):\s*$/i.exec(entry);
        const algorithm = match === null ? undefined : DIGESTS.get((match[1] ?? "").toLowerCase());
        return match === null || algorithm === undefined ? [] : [createHash(algorithm).update(body ?? "").digest("base64") === match[2]];
    });
    return checked.length === 0 ? undefined : checked.includes(true);
};

// Why this challenge cannot be answered whatever its method, or undefined: another intent, a field no credential may
// go in, a lapsed or unreadable expiry, or a digest of another body.
const challengeRefusal = (challenge: MppChallenge, sent: SentRequest): string | undefined => {
    if (challenge.intent !== "charge") {
        return `it asks for a ${challenge.intent.slice(0, 40)}, and this wallet pays one-time charges only`;
    }
    if (credentialFieldOf(challenge) === undefined) {
        return `it wants its credential in a field the protocol does not allow (${(challenge.header ?? "").slice(0, 40)})`;
    }
    const expires = challenge.expires === undefined ? undefined : Date.parse(challenge.expires);
    if (expires !== undefined && (Number.isNaN(expires) || expires <= sent.nowMs)) {
        return Number.isNaN(expires) ? "its expiry is not a date" : "it expired before it could be paid";
    }
    const digest = challenge.digest === undefined ? true : digestMatches(challenge.digest, sent.body);
    if (digest !== true) {
        return digest === undefined ? "it binds the price to the request body by a digest this wallet cannot compute" : "it binds the price to another request body than the one sent";
    }
    return undefined;
};

// A charge request read by its method: the price where it is one this wallet pays, else why not.
const readingOf = (method: string, request: ChargeRequest): Reading => {
    if (method === "usdc") {
        return usdcOf(request);
    }
    if (method === "solana") {
        return solanaPull(request, SolanaDetailsSchema.safeParse(request.methodDetails ?? {}).data, false);
    }
    return refuse(OTHER_METHODS.get(method) ?? `"${method}" is a payment method this wallet does not know`);
};

// One read challenge as a quote, or the sentence saying why it is none, which names its method and intent.
const quoteOf = (read: MppChallengeRead, url: string, sent: SentRequest): MppQuote | string => {
    if (!read.ok) {
        return `${read.method ?? "a method"}: ${read.reason}`;
    }
    const { challenge } = read;
    const named = `${challenge.method}/${challenge.intent}`;
    const unpayable = challengeRefusal(challenge, sent);
    if (unpayable !== undefined) {
        return `${named}: ${unpayable}`;
    }
    const request = ChargeRequestSchema.parse(read.request);
    const reading = readingOf(challenge.method, request);
    if ("refusal" in reading) {
        return `${named}: ${reading.refusal}`;
    }
    const known = reading.chainId === undefined ? undefined : USDC_NETWORKS.find((network) => network.chainId === reading.chainId);
    return {
        url,
        description: challenge.description ?? request.description,
        network: reading.network,
        amountAtomic: reading.amountAtomic,
        asset: reading.asset,
        payTo: reading.payTo,
        maxTimeoutSeconds: VALIDITY_CAP_S,
        domainName: known?.domainName ?? "USD Coin",
        domainVersion: known?.domainVersion ?? "2",
        svm: reading.svm,
        mpp: {
            challenge,
            method: challenge.method === "usdc" ? "usdc" : "solana",
            field: credentialFieldOf(challenge) ?? "Authorization",
            requestBytes: read.requestBytes,
            expiresAtMs: challenge.expires === undefined ? undefined : Date.parse(challenge.expires),
            chainId: reading.chainId,
        },
    };
};

/** Every Payment challenge in a 402's WWW-Authenticate, as quotes this wallet can pay and refusals naming the rest. */
export const readMpp = (authenticate: string | null, url: string, sent: SentRequest): MppRead => {
    const reads = mppChallengesOf(authenticate);
    const read = reads.map((challenge) => quoteOf(challenge, url, sent));
    return {
        offered: reads.length > 0,
        quotes: read.filter((entry): entry is MppQuote => typeof entry !== "string"),
        refusals: read.filter((entry): entry is string => typeof entry === "string"),
    };
};

/** What a 402 offering nothing payable over MPP says: each challenge with why this wallet cannot pay it. */
export const mppUnsupported = (refusals: readonly string[]): string =>
    `this endpoint charges over MPP (the \`Payment\` HTTP auth scheme) only in ways this wallet cannot pay: ${refusals.join("; ").slice(0, 1200)}. ` +
    "It pays MPP's `usdc` method (USDC on Base or Solana) and its `solana` method in USDC where the endpoint pays the fee";

/**
 * The EIP-3009 authorization a `usdc` charge on an EVM chain is paid with: the challenge-bound nonce, valid from a minute
 * ago until the challenge expires or five minutes pass, whichever is sooner.
 */
export const mintMppAuthorization = (quote: MppQuote, from: string, nowMs: number): TransferAuthorization => {
    const nowS = Math.floor(nowMs / 1000);
    const expiresS = quote.mpp.expiresAtMs === undefined ? Number.POSITIVE_INFINITY : Math.floor(quote.mpp.expiresAtMs / 1000);
    return {
        from,
        to: quote.payTo,
        value: quote.amountAtomic.toString(),
        validAfter: String(nowS - CLOCK_SKEW_S),
        validBefore: String(Math.min(expiresS, nowS + VALIDITY_CAP_S)),
        nonce: usdcEvmNonce(quote.mpp.challenge, quote.mpp.requestBytes),
    };
};

const headerOf = (quote: MppQuote, payload: JsonObject, source: string | undefined): PaymentHeader => ({
    name: quote.mpp.field,
    value: mppCredential(quote.mpp.challenge, payload, source),
});

/** The credential for a `usdc` EVM charge: the signed authorization's fields as the EVM charge payload carries them. */
export const mppEvmHeader = (quote: MppQuote, authorization: TransferAuthorization, signature: string): PaymentHeader =>
    headerOf(quote, { type: "authorization", ...authorization, signature }, `did:pkh:eip155:${quote.mpp.chainId ?? 0}:${authorization.from}`);

/** The credential for a Solana pull-mode charge: the transaction, signed by this wallet, waiting on the fee payer. */
export const mppSvmHeader = (quote: MppQuote, transaction: string, payer: string | undefined): PaymentHeader =>
    headerOf(quote, { type: "transaction", transaction }, payer === undefined ? undefined : `did:pkh:${quote.network}:${payer}`);

/**
 * What the endpoint said of the payment: a 2xx's `Payment-Receipt` (its reference kept only where it is a transaction on
 * the wallet's network), or a refusal's status and problem. Undefined for a 2xx with no receipt, which is served.
 */
export const mppSettlement = (quote: MppQuote, status: number, headers: Headers, body: string): Settlement | undefined => {
    if (status < 200 || status >= 300) {
        const problem = mppProblemOf(body);
        return { success: false, transaction: undefined, network: quote.network, errorReason: `the endpoint answered ${status} to the paid retry${problem === undefined ? "" : ` (${problem})`}` };
    }
    const receipt = parseMppReceipt(headers.get("payment-receipt"));
    if (receipt === undefined) {
        return undefined;
    }
    const usdc = walletUsdcOf(quote.network);
    const reference = receipt.reference !== undefined && usdc !== undefined && isWalletTransaction(usdc, receipt.reference) ? receipt.reference : undefined;
    const success = receipt.status === "success";
    return { success, transaction: reference, network: quote.network, errorReason: success ? undefined : `the endpoint's receipt says ${receipt.status.slice(0, 40)}` };
};
