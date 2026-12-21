import { z } from "zod";
import { SOLANA_USDC_NETWORKS } from "../x402.js";
import { base58Encode, buildSvmTransfer, decodeSvmBase64, encodeSvmTransaction, toBase64 } from "./x402-svm.js";
import {
    latestBlockhash,
    latestLandingHeight,
    readSvmPayment,
    readSvmUsdcBalance,
    sendSvmTransaction,
    simulateSvmTransaction,
    type SvmPaymentQuery,
} from "./x402-svm-chain.js";

// A Solana payment is closed only by the chain: a landed transaction carrying its message, or a height past what its
// blockhash allows with none. Pins that a named signature is checked against the message, never believed, and that
// `lapsed` (which frees a cap) is said only once the chain can no longer take the transaction.

const DEVNET = SOLANA_USDC_NETWORKS[1]!;
const address = (seed: number): string => base58Encode(Uint8Array.from({ length: 32 }, (_, index) => (seed * 31 + index) % 251));
const PAYER = address(1);
const signature = (seed: number): string => base58Encode(Uint8Array.from({ length: 64 }, (_, index) => (seed + index) % 256));

const transfer = (memo: string) =>
    buildSvmTransfer({ feePayer: address(2), owner: PAYER, payTo: address(3), mint: DEVNET.asset, decimals: 6, amount: 5_000n, blockhash: address(4), memo });

// The transaction as the chain returns it: both slots signed.
const landedWire = (unsigned: string): string => {
    const { messageBytes } = decodeSvmBase64(unsigned);
    return toBase64(encodeSvmTransaction([new Uint8Array(64).fill(7), new Uint8Array(64).fill(8)], messageBytes));
};

interface ChainState {
    readonly height: number;
    // Transactions by signature: the wire and whether it failed.
    readonly transactions: Record<string, { readonly wire: string; readonly err?: unknown }>;
    readonly history?: readonly { signature: string; err: unknown; blockTime: number | null }[];
}

const RpcRequestSchema = z.object({ method: z.string(), params: z.array(z.unknown()) });

const rpc = (state: ChainState) => {
    const calls: string[] = [];
    const fetchFn: typeof fetch = Object.assign(
        async (_url: string | URL | Request, init?: RequestInit) => {
            const { method, params } = RpcRequestSchema.parse(JSON.parse(String(init?.body)));
            calls.push(method);
            const result = (() => {
                switch (method) {
                    case "getBlockHeight":
                        return state.height;
                    case "getLatestBlockhash":
                        return { context: { slot: 1 }, value: { blockhash: address(9), lastValidBlockHeight: state.height + 150 } };
                    case "getTransaction": {
                        const found = state.transactions[String(params[0])];
                        return found === undefined ? null : { slot: 5, meta: { err: found.err ?? null }, transaction: [found.wire, "base64"] };
                    }
                    case "getSignaturesForAddress":
                        return state.history ?? [];
                    case "getTokenAccountsByOwner":
                        return {
                            value: [
                                { account: { data: { parsed: { info: { tokenAmount: { amount: "1500000" } } } } } },
                                { account: { data: { parsed: { info: { tokenAmount: { amount: "250000" } } } } } },
                            ],
                        };
                    default:
                        throw new Error(`unexpected ${method}`);
                }
            })();
            return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }));
        },
        { preconnect: () => undefined },
    );
    return { fetchFn, calls };
};

const ours = transfer("our-nonce-0001");
const theirs = transfer("another-payment");
const query = (over: Partial<SvmPaymentQuery> = {}): SvmPaymentQuery => ({
    payer: PAYER,
    messageHash: ours.messageHash,
    lastValidBlockHeight: 1_000n,
    signedAt: 1_700_000_000,
    ...over,
});

describe("what became of a Solana payment", () => {
    it("settles on the signature an endpoint named, once its message is this payment's", async () => {
        const chain = rpc({ height: 900, transactions: { [signature(1)]: { wire: landedWire(ours.transaction) } } });
        expect(await readSvmPayment(DEVNET, query({ transaction: signature(1) }), chain.fetchFn)).toEqual({ state: "settled", transaction: signature(1) });
        expect(chain.calls).toEqual(["getTransaction"]);
    });

    it("does not believe a named signature that carries another message, and stays open while the blockhash may still land", async () => {
        const chain = rpc({ height: 1_000, transactions: { [signature(1)]: { wire: landedWire(theirs.transaction) } } });
        expect(await readSvmPayment(DEVNET, query({ transaction: signature(1) }), chain.fetchFn)).toEqual({ state: "open" });
        expect(chain.calls).toEqual(["getTransaction", "getBlockHeight"]);
    });

    it("calls a transaction that landed and failed lapsed: nothing moved, and its message can never land again", async () => {
        const chain = rpc({ height: 900, transactions: { [signature(1)]: { wire: landedWire(ours.transaction), err: { InstructionError: [2, "Custom"] } } } });
        expect(await readSvmPayment(DEVNET, query({ transaction: signature(1) }), chain.fetchFn)).toEqual({ state: "lapsed" });
    });

    it("finds an unnamed payment in the payer's history once the blockhash expired, oldest first", async () => {
        const chain = rpc({
            height: 1_001,
            transactions: { [signature(2)]: { wire: landedWire(theirs.transaction) }, [signature(3)]: { wire: landedWire(ours.transaction) } },
            history: [
                { signature: signature(4), err: null, blockTime: 1_700_000_900 },
                { signature: signature(3), err: null, blockTime: 1_700_000_030 },
                { signature: signature(2), err: null, blockTime: 1_700_000_010 },
                { signature: signature(5), err: null, blockTime: 1_699_990_000 },
            ],
        });
        expect(await readSvmPayment(DEVNET, query(), chain.fetchFn)).toEqual({ state: "settled", transaction: signature(3) });
        // Height, history, then the window's transactions from the oldest until this one: never the one before signing.
        expect(chain.calls).toEqual(["getBlockHeight", "getSignaturesForAddress", "getTransaction", "getTransaction"]);
    });

    it("calls it lapsed once the blockhash expired and no successful transaction of the payer carries it", async () => {
        const chain = rpc({
            height: 1_001,
            transactions: { [signature(2)]: { wire: landedWire(ours.transaction) } },
            history: [{ signature: signature(2), err: { InstructionError: [2, "Custom"] }, blockTime: 1_700_000_010 }],
        });
        expect(await readSvmPayment(DEVNET, query(), chain.fetchFn)).toEqual({ state: "lapsed" });
    });

    it("concludes nothing from a full page of history still inside the window", async () => {
        const history = Array.from({ length: 1000 }, (_, index) => ({ signature: signature(index % 200), err: null, blockTime: 1_700_000_100 }));
        const chain = rpc({ height: 1_001, transactions: {}, history });
        expect(await readSvmPayment(DEVNET, query(), chain.fetchFn)).toEqual({ state: "open" });
        expect(chain.calls).toEqual(["getBlockHeight", "getSignaturesForAddress"]);
    });

    it("throws where the chain could not be read, for the caller to ask again", async () => {
        const fetchFn: typeof fetch = Object.assign(async () => new Response("busy", { status: 429 }), { preconnect: () => undefined });
        await expect(readSvmPayment(DEVNET, query(), fetchFn)).rejects.toThrow("answered 429");
    });
});

describe("reads beside the payment", () => {
    it("bounds a payment's landing at two blockhash lifetimes past the chain's height, and reads a blockhash and a balance", async () => {
        const chain = rpc({ height: 5_000, transactions: {} });
        expect(await latestLandingHeight(DEVNET, chain.fetchFn)).toBe(5_300n);
        expect(await latestBlockhash(DEVNET, chain.fetchFn)).toEqual({ blockhash: address(9), lastValidBlockHeight: 5_150n });
        expect(await readSvmUsdcBalance(DEVNET, PAYER, chain.fetchFn)).toBe(1_750_000n);
    });
});

/* The platform's own withdrawal: tried before it is signed, then sent. The RPC's answer is all either has to go on. */
const answering = (answer: Record<string, unknown>) => {
    const asked: { method: string; params: unknown[] }[] = [];
    const fetchFn: typeof fetch = Object.assign(
        async (_url: string | URL | Request, init?: RequestInit) => {
            const request = RpcRequestSchema.parse(JSON.parse(String(init?.body)));
            asked.push(request);
            return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, ...answer }));
        },
        { preconnect: () => undefined },
    );
    return { fetchFn, asked };
};

describe("trying and sending the platform's own transaction", () => {
    it("tries it unsigned at confirmed and says nothing where it would run", async () => {
        const chain = answering({ result: { context: { slot: 1 }, value: { err: null, logs: ["Program log: ok"], unitsConsumed: 13_923 } } });
        expect(await simulateSvmTransaction(DEVNET, ours.transaction, chain.fetchFn)).toBeUndefined();
        expect(chain.asked).toEqual([
            { method: "simulateTransaction", params: [ours.transaction, { encoding: "base64", sigVerify: false, commitment: "confirmed" }] },
        ]);
    });

    it("says why it would fail, and whether the fee payer is what cannot pay", async () => {
        const unfunded = answering({ result: { value: { err: "InvalidAccountForFee", logs: [] } } });
        expect(await simulateSvmTransaction(DEVNET, ours.transaction, unfunded.fetchFn)).toEqual({ error: `"InvalidAccountForFee"`, log: undefined, feePayer: true });
        const rent = answering({
            result: { value: { err: { InstructionError: [2, { Custom: 1 }] }, logs: ["Transfer: insufficient lamports 1000, need 2039280", "Program 111 failed: custom program error: 0x1"] } },
        });
        expect((await simulateSvmTransaction(DEVNET, ours.transaction, rent.fetchFn))?.feePayer).toBe(true);
        // Devnet's answer to a withdrawal of more than the member's USDC account holds (2026-12-21).
        const short = answering({
            result: {
                value: {
                    err: { InstructionError: [3, { Custom: 1 }] },
                    logs: ["Program log: Error: insufficient funds", "Program TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA failed: custom program error: 0x1"],
                },
            },
        });
        expect(await simulateSvmTransaction(DEVNET, ours.transaction, short.fetchFn)).toEqual({
            error: `{"InstructionError":[3,{"Custom":1}]}`,
            log: "Program log: Error: insufficient funds",
            feePayer: false,
        });
    });

    it("sends it base64 with a preflight and answers its signature; a refused preflight throws with the RPC's words", async () => {
        const sent = answering({ result: signature(6) });
        expect(await sendSvmTransaction(DEVNET, ours.transaction, sent.fetchFn)).toBe(signature(6));
        expect(sent.asked).toEqual([{ method: "sendTransaction", params: [ours.transaction, { encoding: "base64", preflightCommitment: "confirmed" }] }]);
        const refused = answering({ error: { code: -32002, message: "Transaction simulation failed: Blockhash not found" } });
        await expect(sendSvmTransaction(DEVNET, ours.transaction, refused.fetchFn)).rejects.toThrow("Blockhash not found");
        const garbled = answering({ result: "not-a-signature" });
        await expect(sendSvmTransaction(DEVNET, ours.transaction, garbled.fetchFn)).rejects.toThrow("no readable signature");
    });
});
