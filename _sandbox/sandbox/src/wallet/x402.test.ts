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

it("reads a v2 challenge off the response header", () => {
    const parsed = parseChallenge("https://api.example.com/premium", new Headers({ "payment-required": base64(V2_CHALLENGE) }), "");
    expect(parsed.kind).toBe("quotes");
    if (parsed.kind !== "quotes") {
        return;
    }
    expect(parsed.quotes).toHaveLength(1);
    expect(parsed.quotes[0]).toMatchObject({
        x402Version: 2,
        url: "https://api.example.com/premium",
        network: "eip155:8453",
        amountAtomic: 100_000n,
        payTo: "0x209693Bc6afc0C5328bA36FaF03C514EF312287C",
        domainName: "USD Coin",
    });
});

it("reads a v1 challenge off the 402 body, and normalizes its network name to CAIP-2", () => {
    const body = JSON.stringify({
        x402Version: 1,
        accepts: [
            {
                scheme: "exact",
                network: "base",
                maxAmountRequired: "50000",
                asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
                payTo: "0x209693Bc6afc0C5328bA36FaF03C514EF312287C",
                resource: "https://api.example.com/v1",
                description: "One lookup",
            },
        ],
    });
    const parsed = parseChallenge("https://api.example.com/v1", new Headers(), body);
    expect(parsed.kind).toBe("quotes");
    if (parsed.kind !== "quotes") {
        return;
    }
    // The whole point of the adapter: a v1 wire lands in the same vocabulary the policy check reads.
    expect(parsed.quotes[0]).toMatchObject({ x402Version: 1, network: "eip155:8453", v1Network: "base", amountAtomic: 50_000n });
});

it("refuses the MPP dialect by name rather than misreading it as an x402 price", () => {
    const parsed = parseChallenge(
        "https://mpp.example.com/plan",
        new Headers({ "www-authenticate": `Payment id="abc", realm="mpp.example.com", method="stripe", intent="charge"` }),
        `{"type":"https://paymentauth.org/problems/payment-required","status":402}`,
    );
    expect(parsed.kind).toBe("unsupported");
    if (parsed.kind !== "unsupported") {
        return;
    }
    expect(parsed.reason).toContain("MPP");
});

it("treats a 402 with no machine-readable challenge as no challenge at all", () => {
    expect(parseChallenge("https://api.example.com/x", new Headers(), "please subscribe").kind).toBe("none");
});

it("refuses a challenge that offers no exact-scheme price", () => {
    const parsed = parseChallenge(
        "https://api.example.com/premium",
        new Headers({ "payment-required": base64({ ...V2_CHALLENGE, accepts: [{ ...V2_CHALLENGE.accepts[0], scheme: "upto" }] }) }),
        "",
    );
    expect(parsed.kind).toBe("unsupported");
});

it("mints an authorization bounded by the challenge's own timeout, capped at five minutes", () => {
    const now = 1_800_000_000_000;
    const quotes = parseChallenge("https://api.example.com/premium", new Headers({ "payment-required": base64(V2_CHALLENGE) }), "");
    if (quotes.kind !== "quotes") {
        throw new Error("expected quotes");
    }
    const authorization = mintAuthorization(quotes.quotes[0]!, "0x857b06519E91e3A54538791bDbb0E22373e36b66", now);
    expect(authorization.value).toBe("100000");
    expect(authorization.to).toBe("0x209693Bc6afc0C5328bA36FaF03C514EF312287C");
    // 60s from the challenge, and the window opens a minute early to tolerate a merchant's slow clock.
    expect(Number(authorization.validBefore) - Math.floor(now / 1000)).toBe(60);
    expect(Number(authorization.validAfter)).toBe(Math.floor(now / 1000) - 60);
    // 32 bytes of randomness, the standard's replay guard.
    expect(authorization.nonce).toMatch(/^0x[0-9a-f]{64}$/);
});

it("caps an over-long validity window rather than signing what the endpoint asked for", () => {
    const greedy = { ...V2_CHALLENGE, accepts: [{ ...V2_CHALLENGE.accepts[0], maxTimeoutSeconds: 86_400 }] };
    const parsed = parseChallenge("https://api.example.com/premium", new Headers({ "payment-required": base64(greedy) }), "");
    if (parsed.kind !== "quotes") {
        throw new Error("expected quotes");
    }
    const now = 1_800_000_000_000;
    const authorization = mintAuthorization(parsed.quotes[0]!, "0x857b06519E91e3A54538791bDbb0E22373e36b66", now);
    expect(Number(authorization.validBefore) - Math.floor(now / 1000)).toBe(300);
});

it("builds the retry header in the challenge's own wire version", () => {
    const v2 = parseChallenge("https://api.example.com/premium", new Headers({ "payment-required": base64(V2_CHALLENGE) }), "");
    if (v2.kind !== "quotes") {
        throw new Error("expected quotes");
    }
    const authorization = mintAuthorization(v2.quotes[0]!, "0x857b06519E91e3A54538791bDbb0E22373e36b66", 1_800_000_000_000);
    const header = paymentHeader(v2.quotes[0]!, authorization, `0x${"ab".repeat(65)}`);
    expect(header.name).toBe("PAYMENT-SIGNATURE");
    const decoded = JSON.parse(Buffer.from(header.value, "base64").toString("utf8")) as Record<string, unknown>;
    expect(decoded["x402Version"]).toBe(2);
    // The server matches the retry against the requirement it offered, so it rides back verbatim.
    expect(decoded["accepted"]).toEqual(V2_CHALLENGE.accepts[0]);
});

it("reads the settlement the server reports, in either header spelling", () => {
    const settled = { success: true, transaction: "0xdeadbeef", network: "eip155:8453", payer: "0x857b" };
    expect(parseSettlement(new Headers({ "payment-response": base64(settled) }))).toMatchObject({ success: true, transaction: "0xdeadbeef" });
    expect(parseSettlement(new Headers({ "x-payment-response": base64({ success: false, errorReason: "insufficient_funds" }) }))).toMatchObject({
        success: false,
        errorReason: "insufficient_funds",
    });
    expect(parseSettlement(new Headers())).toBeUndefined();
});

// What the ledger keeps of a signature (its payer, nonce and expiry) is what the platform's sign route checks, so a
// minted authorization must be one the signer's schema takes: reconciling reads the same nonce back off the chain.
it("mints an authorization the signer's own schema accepts, with an approval and the conversation beside it", () => {
    const parsed = parseChallenge("https://api.example.com/premium", new Headers({ "payment-required": base64(V2_CHALLENGE) }), "");
    if (parsed.kind !== "quotes") {
        throw new Error("expected quotes");
    }
    const quote = parsed.quotes[0]!;
    const authorization = mintAuthorization(quote, "0x857b06519E91e3A54538791bDbb0E22373e36b66", 1_800_000_000_000);
    const body = {
        network: quote.network,
        asset: quote.asset,
        domainName: quote.domainName,
        domainVersion: quote.domainVersion,
        amountUsd: "0.10",
        host: "api.example.com",
        authorization,
        approvalId: "appr_1",
        conversationId: "conv-1",
    };
    expect(WalletSignBodySchema.parse(body)).toEqual(body);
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
        const v2 = svmPaymentHeader(v2Quote[0]!, "AQID");
        expect(v2.name).toBe("PAYMENT-SIGNATURE");
        const sent = z.object({ x402Version: z.number(), resource: z.unknown(), accepted: z.unknown(), payload: z.unknown() }).parse(JSON.parse(Buffer.from(v2.value, "base64").toString("utf8")));
        expect(sent).toEqual({ x402Version: 2, resource: { url: "https://api.example.com/premium" }, accepted: requirement({ feePayer: FEE_PAYER }), payload: { transaction: "AQID" } });
    });
});

describe("the balance off the chain", () => {
    const base = USDC_NETWORKS[0]!;
    const rpc = (answer: () => Response): typeof fetch => (async () => answer()) as unknown as typeof fetch;

    it("reads balanceOf as atomic units", async () => {
        const balance = await usdcBalance(base, "0x857b06519E91e3A54538791bDbb0E22373e36b66", rpc(() => Response.json({ jsonrpc: "2.0", id: 1, result: "0x0f4240" })));
        expect(balance).toBe(1_000_000n);
    });

    it("answers nothing, never a zero, where the chain could not be read", async () => {
        expect(await usdcBalance(base, "0x857b06519E91e3A54538791bDbb0E22373e36b66", rpc(() => new Response("bad gateway", { status: 502 })))).toBeUndefined();
        expect(await usdcBalance(base, "0x857b06519E91e3A54538791bDbb0E22373e36b66", rpc(() => Response.json({ jsonrpc: "2.0", id: 1, error: { message: "rate limited" } })))).toBeUndefined();
    });
});
