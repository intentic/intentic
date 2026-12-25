import { WalletSignBodySchema } from "@intentic/api-contract/ingress";
import { SOLANA_USDC_NETWORKS, USDC_NETWORKS } from "@intentic/sandbox-contract/x402";
import { z } from "zod";
import { mintAuthorization, parseChallenge, parseSettlement, paymentHeader, svmPaymentHeader, usdcBalance } from "./x402.js";

/* The wire, driven with the strings a real endpoint would actually send. */

const base64 = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString("base64");

const V2_CHALLENGE = {
    x402Version: 2,
    error: "PAYMENT-SIGNATURE header is required",
    resource: { url: "https://api.example.com/premium", description: "Premium market data", mimeType: "application/json" },
    accepts: [
        {
            scheme: "exact",
            network: "eip155:8453",
            amount: "100000",
            asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
            payTo: "0x209693Bc6afc0C5328bA36FaF03C514EF312287C",
            maxTimeoutSeconds: 60,
            extra: { name: "USD Coin", version: "2" },
        },
    ],
};

const WALLET = "0x857b06519E91e3A54538791bDbb0E22373e36b66";
const NOW = 1_800_000_000_000;

const v2 = (accepts: readonly unknown[]) => new Headers({ "payment-required": base64({ ...V2_CHALLENGE, accepts }) });

// The prices a 402 states, where it states any.
const quotesIn = (headers: Headers, body = "") => {
    const parsed = parseChallenge("https://api.example.com/premium", headers, body);
    if (parsed.kind !== "quotes") {
        throw new Error(`expected quotes, not ${parsed.kind}`);
    }
    return parsed.quotes;
};

it("reads a v2 challenge off the response header, and a v1 one off the 402's body with its network by CAIP-2", () => {
    expect(quotesIn(v2(V2_CHALLENGE.accepts))).toEqual([
        expect.objectContaining({
            x402Version: 2,
            url: "https://api.example.com/premium",
            network: "eip155:8453",
            amountAtomic: 100_000n,
            payTo: "0x209693Bc6afc0C5328bA36FaF03C514EF312287C",
            domainName: "USD Coin",
        }),
    ]);
    const { scheme, asset, payTo } = V2_CHALLENGE.accepts[0]!;
    const v1 = JSON.stringify({ x402Version: 1, accepts: [{ scheme, network: "base", maxAmountRequired: "50000", asset, payTo, resource: "https://api.example.com/v1" }] });
    expect(quotesIn(new Headers(), v1)).toEqual([expect.objectContaining({ x402Version: 1, network: "eip155:8453", v1Network: "base", amountAtomic: 50_000n })]);
});

it("states no price for a 402 with no challenge on it, nor for one with no exact-scheme price", () => {
    expect(parseChallenge("https://api.example.com/x", new Headers(), "please subscribe").kind).toBe("none");
    expect(parseChallenge("https://api.example.com/premium", v2([{ ...V2_CHALLENGE.accepts[0], scheme: "upto" }]), "").kind).toBe("unsupported");
});

// What the ledger keeps of a signature (its payer, nonce and expiry) is what the platform's sign route checks, so a
// minted authorization must be one the signer's schema takes: reconciling reads the same nonce back off the chain.
it("mints an authorization the signer takes, for the challenge's own timeout and five minutes at most, each with its own nonce", () => {
    const [quote] = quotesIn(v2(V2_CHALLENGE.accepts));
    const authorization = mintAuthorization(quote!, WALLET, NOW);
    expect(authorization).toEqual({
        from: WALLET,
        to: "0x209693Bc6afc0C5328bA36FaF03C514EF312287C",
        value: "100000",
        // The window opens a minute early to tolerate a merchant's slow clock.
        validAfter: String(NOW / 1000 - 60),
        validBefore: String(NOW / 1000 + 60),
        nonce: expect.stringMatching(/^0x[0-9a-f]{64}$/),
    });
    expect(mintAuthorization(quote!, WALLET, NOW).nonce).not.toBe(authorization.nonce);
    const { network, asset, domainName, domainVersion } = quote!;
    const body = { network, asset, domainName, domainVersion, amountUsd: "0.10", host: "api.example.com", authorization, approvalId: "appr_1", conversationId: "conv-1" };
    expect(WalletSignBodySchema.parse(body)).toEqual(body);
    // An endpoint asking for a day is given five minutes.
    const [greedy] = quotesIn(v2([{ ...V2_CHALLENGE.accepts[0], maxTimeoutSeconds: 86_400 }]));
    expect(mintAuthorization(greedy!, WALLET, NOW).validBefore).toBe(String(NOW / 1000 + 300));
});

it("answers in the challenge's own wire version, echoing the requirement it was offered", () => {
    const [quote] = quotesIn(v2(V2_CHALLENGE.accepts));
    const authorization = mintAuthorization(quote!, WALLET, NOW);
    const header = paymentHeader(quote!, authorization, `0x${"ab".repeat(65)}`);
    expect(header.name).toBe("PAYMENT-SIGNATURE");
    expect(JSON.parse(Buffer.from(header.value, "base64").toString("utf8"))).toEqual({
        x402Version: 2,
        resource: V2_CHALLENGE.resource,
        accepted: V2_CHALLENGE.accepts[0],
        payload: { signature: `0x${"ab".repeat(65)}`, authorization },
    });
});

it("reads the settlement the server reports, in either header spelling", () => {
    expect(parseSettlement(new Headers({ "payment-response": base64({ success: true, transaction: "0xdeadbeef" }) }))).toMatchObject({ success: true, transaction: "0xdeadbeef" });
    expect(parseSettlement(new Headers({ "x-payment-response": base64({ success: false, errorReason: "insufficient_funds" }) }))).toMatchObject({
        success: false,
        errorReason: "insufficient_funds",
    });
    expect(parseSettlement(new Headers())).toBeUndefined();
});

// (2026-12-21) The SVM exact scheme (specs/schemes/exact/scheme_exact_svm.md): the same requirement fields, with the
// facilitator's fee payer in `extra`, and a payload that is the transaction itself.
describe("a Solana price", () => {
    const [MAINNET, DEVNET] = [SOLANA_USDC_NETWORKS[0]!, SOLANA_USDC_NETWORKS[1]!];
    const FEE_PAYER = "EwWqGE4ZFKLofuestmU4LDdK7XM1N4ALgdZccwYugwGd";
    const PAY_TO = "2wKupLR9q6wXYppw8Gr2NvWxKBUqm4PPJKkQfoxHDBg4";
    const BLOCKHASH = "5Tx8F3jgSHx21CbtjwmdaKPLM5tWmreWAnPrbqHomSJF";
    const requirement = (extra: Record<string, unknown>) => ({
        scheme: "exact",
        network: MAINNET.network,
        amount: "1000",
        asset: MAINNET.asset,
        payTo: PAY_TO,
        maxTimeoutSeconds: 60,
        extra,
    });
    const quotesOf = (accepts: unknown[]) => {
        const parsed = parseChallenge("https://api.example.com/premium", new Headers({ "payment-required": base64({ x402Version: 2, resource: { url: "https://api.example.com/premium" }, accepts }) }), "");
        return parsed.kind === "quotes" ? parsed.quotes : parsed;
    };

    it("reads the fee payer, the seller's memo and a well-formed blockhash hint, and knows the network's v1 name", () => {
        expect(quotesOf([requirement({ feePayer: FEE_PAYER, memo: "order-42", recentBlockhash: BLOCKHASH })])).toEqual([
            expect.objectContaining({
                network: MAINNET.network,
                v1Network: "solana",
                amountAtomic: 1000n,
                asset: MAINNET.asset,
                payTo: PAY_TO,
                svm: { feePayer: FEE_PAYER, memo: "order-42", recentBlockhash: BLOCKHASH },
            }),
        ]);
        // A hint that is no blockhash is ignored, and the client reads its own.
        expect(quotesOf([requirement({ feePayer: FEE_PAYER, recentBlockhash: "not-a-hash" })])).toEqual([
            expect.objectContaining({ svm: { feePayer: FEE_PAYER, memo: undefined, recentBlockhash: undefined } }),
        ]);
    });

    it("drops a Solana price without a usable fee payer, which the scheme requires", () => {
        expect(quotesOf([requirement({})])).toEqual({ kind: "unsupported", reason: "the endpoint's x402 challenge offers no exact-scheme price" });
        expect(quotesOf([requirement({ feePayer: "0x857b06519E91e3A54538791bDbb0E22373e36b66" })])).toMatchObject({ kind: "unsupported" });
        // An EVM price beside it is unaffected.
        const beside = quotesOf([requirement({}), V2_CHALLENGE.accepts[0]]);
        expect(beside).toEqual([expect.objectContaining({ network: "eip155:8453" })]);
        expect(Array.isArray(beside) && beside[0]?.svm).toBeUndefined();
    });

    it("reads a v1 Solana challenge by the network's v1 name, and answers in the challenge's own version", () => {
        const body = JSON.stringify({
            x402Version: 1,
            accepts: [{ scheme: "exact", network: "solana-devnet", maxAmountRequired: "1000", asset: DEVNET.asset, payTo: PAY_TO, resource: "https://api.example.com/premium", extra: { feePayer: FEE_PAYER } }],
        });
        const parsed = parseChallenge("https://api.example.com/premium", new Headers(), body);
        if (parsed.kind !== "quotes") {
            throw new Error("expected quotes");
        }
        const quote = parsed.quotes[0]!;
        expect(quote).toMatchObject({ x402Version: 1, network: DEVNET.network, v1Network: "solana-devnet", svm: { feePayer: FEE_PAYER } });
        const v1 = svmPaymentHeader(quote, "AQID");
        expect(v1.name).toBe("X-PAYMENT");
        expect(JSON.parse(Buffer.from(v1.value, "base64").toString("utf8"))).toEqual({ x402Version: 1, scheme: "exact", network: "solana-devnet", payload: { transaction: "AQID" } });
        const v2Quote = quotesOf([requirement({ feePayer: FEE_PAYER })]);
        if (!Array.isArray(v2Quote)) {
            throw new Error("expected quotes");
        }
        const header = svmPaymentHeader(v2Quote[0]!, "AQID");
        expect(header.name).toBe("PAYMENT-SIGNATURE");
        const sent = z.object({ x402Version: z.number(), resource: z.unknown(), accepted: z.unknown(), payload: z.unknown() }).parse(JSON.parse(Buffer.from(header.value, "base64").toString("utf8")));
        expect(sent).toEqual({ x402Version: 2, resource: { url: "https://api.example.com/premium" }, accepted: requirement({ feePayer: FEE_PAYER }), payload: { transaction: "AQID" } });
    });
});

it("reads the balance off the chain as atomic units, and answers nothing, never a zero, where it could not be read", async () => {
    const read = (answer: Response) => usdcBalance(USDC_NETWORKS[0]!, WALLET, (async () => answer) as unknown as typeof fetch);
    expect(await read(Response.json({ jsonrpc: "2.0", id: 1, result: "0x0f4240" }))).toBe(1_000_000n);
    expect(await read(new Response("bad gateway", { status: 502 }))).toBeUndefined();
    expect(await read(Response.json({ jsonrpc: "2.0", id: 1, error: { message: "rate limited" } }))).toBeUndefined();
});
