import { z } from "zod";
import type { SolanaUsdcNetwork } from "../x402.js";
import { associatedTokenAddress, fromBase64, isSolanaSignature, svmMessageHash, wireMessageBytes } from "./x402-svm.js";

/* WHAT THE SOLANA CHAIN SAYS OF A PAYMENT (2026-12-21), the counterpart of x402.ts's EIP-3009 reads, over plain JSON-RPC.
 * A Solana payment has no nonce to ask a contract about: its transaction's id is the sponsor's signature, which the
 * signer never sees, and only the endpoint's settlement names it. So a payment is known by its message (the SHA-256 of
 * the message bytes every signature covers), and two facts close it:
 *   - a transaction carrying that message landed and succeeded: the money moved (`settled`);
 *   - the chain's height passed the last one its blockhash allowed, and no successful transaction of the payer carries
 *     the message: it can never land (`lapsed`), and nothing moved.
 * Until one holds the payment is `open`, and a cap keeps counting it. Both the daemon's reconcile and the platform's
 * catch-up ask through here. */

// The blocks a blockhash stays usable for (the runtime's MAX_PROCESSING_AGE).
export const BLOCKHASH_LIFETIME_BLOCKS = 150n;

// The payer's recent transactions read in one pass, and how many of them a pass fetches whole to compare messages.
const SIGNATURES_PAGE = 1000;
const SCAN_MAX = 25;
// How far before its signing a landed transaction's block time may read, for a validator's clock behind this one.
const BLOCK_TIME_SKEW_S = 120;

const RpcAnswerSchema = z.object({ result: z.unknown().optional(), error: z.object({ message: z.string().optional() }).optional() });

interface RpcCall<T> {
    readonly method: string;
    readonly params: readonly unknown[];
    // The result's shape, and what it is called in the sentence a refusal says.
    readonly schema: z.ZodType<T>;
    readonly what: string;
}

const rpcCall = async <T>(network: SolanaUsdcNetwork, call: RpcCall<T>, fetchFn: typeof fetch, signal?: AbortSignal): Promise<T> => {
    const response = await fetchFn(network.rpc, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: call.method, params: call.params }),
        signal: signal ?? AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
        throw new Error(`${network.label}'s RPC answered ${response.status} to ${call.method}`);
    }
    const answer = RpcAnswerSchema.safeParse(await response.json());
    if (!answer.success || answer.data.error !== undefined || !("result" in answer.data)) {
        const said = answer.success ? answer.data.error?.message : undefined;
        throw new Error(`${network.label}'s RPC gave no result to ${call.method}${said === undefined ? "" : `: ${said}`}`);
    }
    const result = call.schema.safeParse(answer.data.result);
    if (!result.success) {
        throw new Error(`${network.label}'s RPC answered ${call.method} with no readable ${call.what}`);
    }
    return result.data;
};

const Height = z.union([z.number().int().nonnegative(), z.string().regex(/^\d+$/)]).transform(BigInt);

export interface RecentBlockhash {
    readonly blockhash: string;
    readonly lastValidBlockHeight: bigint;
}

// A blockhash to build against and the last block height it is valid for, at the RPC's default (finalized) commitment,
// as the reference client asks.
export const latestBlockhash = async (network: SolanaUsdcNetwork, fetchFn: typeof fetch = fetch, signal?: AbortSignal): Promise<RecentBlockhash> => {
    const schema = z.object({ value: z.object({ blockhash: z.string(), lastValidBlockHeight: Height }) });
    return (await rpcCall(network, { method: "getLatestBlockhash", params: [], schema, what: "blockhash" }, fetchFn, signal)).value;
};

export const blockHeight = async (
    network: SolanaUsdcNetwork,
    commitment: "processed" | "confirmed" | "finalized",
    fetchFn: typeof fetch = fetch,
    signal?: AbortSignal,
): Promise<bigint> => rpcCall(network, { method: "getBlockHeight", params: [{ commitment }], schema: Height, what: "block height" }, fetchFn, signal);

// The last block height at which a transaction signed now could still land, whatever recent blockhash it carries: a
// blockhash is at most a lifetime old, so the chain's height as this RPC sees it plus a lifetime, and a second lifetime
// for an RPC running behind the chain. Never earlier than the truth, which is what lets `lapsed` free a cap.
export const latestLandingHeight = async (network: SolanaUsdcNetwork, fetchFn: typeof fetch = fetch, signal?: AbortSignal): Promise<bigint> =>
    (await blockHeight(network, "processed", fetchFn, signal)) + 2n * BLOCKHASH_LIFETIME_BLOCKS;

const TokenAccountsSchema = z.object({
    value: z.array(
        z.object({
            account: z.object({ data: z.object({ parsed: z.object({ info: z.object({ tokenAmount: z.object({ amount: z.string().regex(/^\d+$/) }) }) }) }) }),
        }),
    ),
});

// `owner`'s USDC on `network`, atomic units: every token account of the mint it owns, the associated one included.
export const readSvmUsdcBalance = async (network: SolanaUsdcNetwork, owner: string, fetchFn: typeof fetch = fetch, signal?: AbortSignal): Promise<bigint> => {
    const accounts = await rpcCall(
        network,
        {
            method: "getTokenAccountsByOwner",
            params: [owner, { mint: network.asset }, { encoding: "jsonParsed", commitment: "confirmed" }],
            schema: TokenAccountsSchema,
            what: "token accounts",
        },
        fetchFn,
        signal,
    );
    return accounts.value.reduce((total, entry) => total + BigInt(entry.account.data.parsed.info.tokenAmount.amount), 0n);
};

/* THE PLATFORM'S OWN TRANSACTIONS (2026-12-21): a withdrawal the platform builds, tries, has signed and sends itself
 * (sandbox-contract protocol/solana/svm-withdraw.ts). */

// The runtime's errors that are the fee payer's account: none on chain, not a plain System account, or too little SOL.
const FEE_PAYER_ERRORS: ReadonlySet<string> = new Set(["AccountNotFound", "InvalidAccountForFee", "InsufficientFundsForFee"]);

export interface SvmSimulationFailure {
    // The runtime's error as the RPC spells it, JSON.
    readonly error: string;
    // The program's last word on it (a log line that failed or says an error), where one did.
    readonly log: string | undefined;
    // Whether it is the fee payer that cannot pay: for its fee, or for the rent of an account it makes.
    readonly feePayer: boolean;
}

const SimulationSchema = z.object({ value: z.object({ err: z.unknown(), logs: z.array(z.string()).nullable().optional() }) });

// What the chain would make of `transaction` (base64) now, its signatures unchecked, so it is tried before anyone signs
// it: undefined where it would run, else why not.
export const simulateSvmTransaction = async (
    network: SolanaUsdcNetwork,
    transaction: string,
    fetchFn: typeof fetch = fetch,
    signal?: AbortSignal,
): Promise<SvmSimulationFailure | undefined> => {
    const params = [transaction, { encoding: "base64", sigVerify: false, commitment: "confirmed" }];
    const { value } = await rpcCall(network, { method: "simulateTransaction", params, schema: SimulationSchema, what: "simulation" }, fetchFn, signal);
    if (value.err === null || value.err === undefined) {
        return undefined;
    }
    const error = JSON.stringify(value.err);
    const logs = value.logs ?? [];
    // A program's own error line says what failed ("Error: insufficient funds"); the runtime's says only its number.
    const log = logs.findLast((line) => line.startsWith("Program log: Error")) ?? logs.findLast((line) => /error|failed|insufficient/i.test(line));
    const named = z.string().safeParse(value.err);
    // The System program's own word where an account's rent could not be paid, the only lamports a withdrawal moves.
    const rent = error === JSON.stringify({ InsufficientFundsForRent: { account_index: 0 } }) || logs.some((line) => /insufficient lamports/i.test(line));
    return { error, log, feePayer: (named.success && FEE_PAYER_ERRORS.has(named.data)) || rent };
};

// Puts a signed transaction (base64) on the network through this RPC, which tries it first at `confirmed` and keeps
// sending it until its blockhash lapses; answers the transaction's signature (its fee payer's).
export const sendSvmTransaction = async (network: SolanaUsdcNetwork, transaction: string, fetchFn: typeof fetch = fetch, signal?: AbortSignal): Promise<string> => {
    const params = [transaction, { encoding: "base64", preflightCommitment: "confirmed" }];
    const schema = z.string().refine(isSolanaSignature);
    return rpcCall(network, { method: "sendTransaction", params, schema, what: "signature" }, fetchFn, signal);
};

// The associated token account a payer spends from, for a reader who wants to show it.
export const usdcAccountOf = (network: SolanaUsdcNetwork, owner: string): string => associatedTokenAddress(owner, network.asset);

const TransactionSchema = z
    .object({
        meta: z.object({ err: z.unknown() }).nullable(),
        transaction: z.tuple([z.string(), z.literal("base64")]),
    })
    .nullable();

interface Landed {
    readonly succeeded: boolean;
    readonly messageHash: string;
}

// A transaction by its signature: whether it succeeded and what message it carried; undefined where the chain has none.
const landedAs = async (network: SolanaUsdcNetwork, signature: string, commitment: "confirmed" | "finalized", fetchFn: typeof fetch): Promise<Landed | undefined> => {
    const found = await rpcCall(
        network,
        { method: "getTransaction", params: [signature, { encoding: "base64", commitment, maxSupportedTransactionVersion: 0 }], schema: TransactionSchema, what: "transaction" },
        fetchFn,
    );
    if (found === null) {
        return undefined;
    }
    return { succeeded: found.meta !== null && found.meta.err === null, messageHash: svmMessageHash(wireMessageBytes(fromBase64(found.transaction[0]))) };
};

const SignaturesSchema = z.array(z.object({ signature: z.string(), err: z.unknown(), blockTime: z.number().nullable().optional() }));

export interface SvmPaymentQuery {
    // The wallet that signed as the transfer's authority: every payment transaction names it, so its history holds them.
    readonly payer: string;
    // The SHA-256 of the message, hex: what was signed, and the payment's only name before it lands.
    readonly messageHash: string;
    // The last block height its blockhash allows, as whoever signed it bounded it.
    readonly lastValidBlockHeight: bigint;
    // The signature someone said it landed as (an endpoint's settlement); checked against the message, never believed.
    readonly transaction?: string | undefined;
    // When it was signed, epoch seconds: a transaction before that cannot be it.
    readonly signedAt?: number | undefined;
}

export type SvmPaymentState = { readonly state: "settled"; readonly transaction: string } | { readonly state: "lapsed" } | { readonly state: "open" };

const OPEN: SvmPaymentState = { state: "open" };

// What became of one payment. Throws where the chain could not be read, which the caller reads as "ask again later".
export const readSvmPayment = async (network: SolanaUsdcNetwork, query: SvmPaymentQuery, fetchFn: typeof fetch = fetch): Promise<SvmPaymentState> => {
    // The transaction someone named, where it is this payment: one read, and the answer whatever the height.
    if (query.transaction !== undefined && isSolanaSignature(query.transaction)) {
        const landed = await landedAs(network, query.transaction, "confirmed", fetchFn);
        if (landed !== undefined && landed.messageHash === query.messageHash) {
            return landed.succeeded ? { state: "settled", transaction: query.transaction } : { state: "lapsed" };
        }
    }
    // The height first, then the history: read the other way round, a transaction landing between the two reads would
    // be missed and the payment called lapsed. At the finalized height every block that could hold it is final too.
    if ((await blockHeight(network, "finalized", fetchFn)) <= query.lastValidBlockHeight) {
        return OPEN;
    }
    const history = await rpcCall(
        network,
        { method: "getSignaturesForAddress", params: [query.payer, { limit: SIGNATURES_PAGE, commitment: "finalized" }], schema: SignaturesSchema, what: "signatures" },
        fetchFn,
    );
    const after = query.signedAt === undefined ? undefined : query.signedAt - BLOCK_TIME_SKEW_S;
    const inWindow = history.filter((entry) => after === undefined || entry.blockTime === null || entry.blockTime === undefined || entry.blockTime >= after);
    // A full page still inside the window may have older entries past it: nothing can be concluded from this one.
    if (history.length === SIGNATURES_PAGE && inWindow.length === history.length) {
        return OPEN;
    }
    // Oldest first: a payment lands within a blockhash's lifetime of its signing, among the first after it.
    const candidates = inWindow.filter((entry) => entry.err === null).toReversed();
    for (const entry of candidates.slice(0, SCAN_MAX)) {
        const landed = await landedAs(network, entry.signature, "finalized", fetchFn);
        if (landed?.succeeded === true && landed.messageHash === query.messageHash) {
            return { state: "settled", transaction: entry.signature };
        }
    }
    return candidates.length > SCAN_MAX ? OPEN : { state: "lapsed" };
};
