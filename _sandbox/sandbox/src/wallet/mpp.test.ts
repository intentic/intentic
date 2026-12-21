import { createHash } from "node:crypto";
import { usdcEvmNonce } from "@intentic/sandbox-contract/protocol/mpp/payment-auth";
import { canonicalJson, toBase64Url, utf8 } from "@intentic/sandbox-contract/protocol/s2s/canonical";
import { TOKEN_PROGRAM } from "@intentic/sandbox-contract/protocol/solana/x402-svm";
import { SOLANA_USDC_NETWORKS } from "@intentic/sandbox-contract/x402";
import { z } from "zod";
import { mintMppAuthorization, mppSettlement, readMpp } from "./mpp.js";
import { type MppQuote, mintAuthorization, parseChallenge, paymentHeader, settlementOf, svmPaymentHeader } from "./x402.js";

/* MPP challenges as this wallet reads them, driven with the strings an endpoint sends (draft-httpauth-payment-01 and the
 * charge drafts of the methods named): the ones it pays become the same quotes x402 prices do, every other is refused by
 * name, and an x402 402 reads exactly as it did before MPP was read at all. */

const RESOURCE = "https://api.example.com/premium";
const NOW = Date.parse("2026-12-21T12:00:00Z");
const ADDRESS = "0x857b06519E91e3A54538791bDbb0E22373e36b66";
const PAY_TO = "0x209693Bc6afc0C5328bA36FaF03C514EF312287C";
const USDC_BASE = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const DEVNET = SOLANA_USDC_NETWORKS[1]!;
const MERCHANT = "AKnL4NNf3DGWZJS6cPknBuEGnVsV4A4m5tgebLHaRSZ9";
const SPONSOR = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";

// A request as an endpoint sends it: JCS-serialized, base64url, the members a test leaves undefined left out.
const jcs = (request: unknown): Uint8Array => utf8(canonicalJson(JSON.parse(JSON.stringify(request))));
const encoded = (request: unknown): string => toBase64Url(jcs(request));

interface Challenge {
    readonly id?: string;
    readonly method: string;
    readonly intent?: string;
    readonly request: unknown;
    readonly expires?: string;
    readonly more?: string;
}

// One `Payment` challenge as WWW-Authenticate carries it.
const challenge = ({ id = "ch_1", method, intent = "charge", request, expires = "2026-12-21T12:05:00Z", more = "" }: Challenge): string =>
    `Payment id="${id}", realm="api.example.com", method="${method}", intent="${intent}", request="${encoded(request)}", expires="${expires}"${more}`;

const usdcOnBase = (over: Record<string, unknown> = {}, evm: Record<string, unknown> = {}) => ({
    amount: "100000",
    currency: USDC_BASE,
    recipient: PAY_TO,
    description: "Premium market data",
    methodDetails: { type: "evm", evm: { chainId: 8453, decimals: 6, credentialTypes: ["authorization"], ...evm } },
    ...over,
});

const solanaCharge = (details: Record<string, unknown> = {}, over: Record<string, unknown> = {}) => ({
    amount: "100000",
    currency: DEVNET.asset,
    recipient: MERCHANT,
    methodDetails: { network: "devnet", decimals: 6, tokenProgram: TOKEN_PROGRAM, feePayer: true, feePayerKey: SPONSOR, ...details },
    ...over,
});

const read = (authenticate: string, body?: string) => readMpp(authenticate, RESOURCE, { body, nowMs: NOW });

const onlyQuote = (authenticate: string): MppQuote => {
    const { quotes, refusals } = read(authenticate);
    expect(refusals).toEqual([]);
    expect(quotes).toHaveLength(1);
    return quotes[0]!;
};

const refusalOf = (authenticate: string): string => {
    const { quotes, refusals } = read(authenticate);
    expect(quotes).toEqual([]);
    expect(refusals).toHaveLength(1);
    return refusals[0]!;
};

// A credential as the endpoint decodes it: base64url JSON after the scheme (draft-httpauth-payment-01 §5.2).
const CredentialSchema = z.object({
    challenge: z.record(z.string(), z.string()),
    source: z.string().optional(),
    payload: z.record(z.string(), z.unknown()),
});
const credentialOf = (value: string) => {
    expect(value.startsWith("Payment ")).toBe(true);
    return CredentialSchema.parse(JSON.parse(Buffer.from(value.slice("Payment ".length), "base64url").toString("utf8")));
};

describe("the `usdc` method on an EVM chain (draft-usdc-charge-00)", () => {
    it("reads the price, recipient, token and chain as a quote on the chain's CAIP-2 network, with native USDC's EIP-712 domain", () => {
        const quote = onlyQuote(challenge({ method: "usdc", request: usdcOnBase() }));
        expect(quote).toMatchObject({
            url: RESOURCE,
            description: "Premium market data",
            network: "eip155:8453",
            amountAtomic: 100_000n,
            asset: USDC_BASE,
            payTo: PAY_TO,
            domainName: "USD Coin",
            domainVersion: "2",
            mpp: { method: "usdc", field: "Authorization", chainId: 8453, expiresAtMs: Date.parse("2026-12-21T12:05:00Z") },
        });
        expect(quote.svm).toBeUndefined();
        // credentialTypes may be left out: an authorization is the profile's one proof.
        expect(onlyQuote(challenge({ method: "usdc", request: usdcOnBase({}, { credentialTypes: undefined }) })).network).toBe("eip155:8453");
    });

    it("mints the authorization with the challenge-bound nonce, valid until the challenge expires or five minutes pass", () => {
        const quote = onlyQuote(challenge({ method: "usdc", request: usdcOnBase(), expires: "2026-12-21T12:02:00Z" }));
        const authorization = mintAuthorization(quote, ADDRESS, NOW);
        expect(authorization).toEqual({
            from: ADDRESS,
            to: PAY_TO,
            value: "100000",
            validAfter: String(NOW / 1000 - 60),
            validBefore: String(Date.parse("2026-12-21T12:02:00Z") / 1000),
            nonce: usdcEvmNonce({ id: "ch_1", realm: "api.example.com" }, jcs(usdcOnBase())),
        });
        // The same challenge always binds the same nonce, so the token contract settles it at most once.
        expect(mintMppAuthorization(quote, ADDRESS, NOW + 5_000).nonce).toBe(authorization.nonce);
        const later = onlyQuote(challenge({ method: "usdc", request: usdcOnBase(), expires: "2026-12-22T12:00:00Z" }));
        expect(Number(mintAuthorization(later, ADDRESS, NOW).validBefore)).toBe(NOW / 1000 + 300);
        const other = onlyQuote(challenge({ id: "ch_2", method: "usdc", request: usdcOnBase() }));
        expect(mintAuthorization(other, ADDRESS, NOW).nonce).not.toBe(authorization.nonce);
    });

    it("answers with a Payment credential echoing the challenge, the authorization and its signature, from the wallet's DID", () => {
        const quote = onlyQuote(challenge({ method: "usdc", request: usdcOnBase(), more: ', opaque="b3JkZXI", description="Premium"' }));
        const authorization = mintAuthorization(quote, ADDRESS, NOW);
        const signature = `0x${"ab".repeat(65)}`;
        const header = paymentHeader(quote, authorization, signature);
        expect(header.name).toBe("Authorization");
        expect(credentialOf(header.value)).toEqual({
            challenge: {
                id: "ch_1",
                realm: "api.example.com",
                method: "usdc",
                intent: "charge",
                request: encoded(usdcOnBase()),
                expires: "2026-12-21T12:05:00Z",
                description: "Premium",
                opaque: "b3JkZXI",
            },
            source: `did:pkh:eip155:8453:${ADDRESS}`,
            payload: { type: "authorization", ...authorization, signature },
        });
    });

    it("puts the credential in Payment-Authorization where the challenge's `header` asks, and refuses any other field", () => {
        const quote = onlyQuote(challenge({ method: "usdc", request: usdcOnBase(), more: ', header="Payment-Authorization"' }));
        expect(paymentHeader(quote, mintAuthorization(quote, ADDRESS, NOW), "0xab").name).toBe("Payment-Authorization");
        expect(refusalOf(challenge({ method: "usdc", request: usdcOnBase(), more: ', header="X-Pay"' }))).toContain("a field the protocol does not allow (X-Pay)");
    });

    it("refuses what its signer cannot make: another proof, split recipients, a token other than 6-decimal USDC", () => {
        expect(refusalOf(challenge({ method: "usdc", request: usdcOnBase({}, { credentialTypes: ["permit2"] }) }))).toContain("does not accept an EIP-3009 authorization");
        expect(refusalOf(challenge({ method: "usdc", request: usdcOnBase({}, { splits: [{ recipient: PAY_TO, amount: "1" }] }) }))).toContain("splits the price");
        expect(refusalOf(challenge({ method: "usdc", request: usdcOnBase({}, { decimals: 18 }) }))).toContain("decimals other than USDC's 6");
        expect(refusalOf(challenge({ method: "usdc", request: usdcOnBase({ amount: "0" }) }))).toContain("no positive amount");
        expect(refusalOf(challenge({ method: "usdc", request: usdcOnBase({ recipient: "nobody" }) }))).toContain("no recipient");
    });
});

describe("Solana pull mode (draft-solana-charge-00, and `usdc`'s Solana profile)", () => {
    it("reads a `solana` charge the endpoint sponsors as the x402 Solana quote: its fee payer, memo and blockhash", () => {
        const blockhash = "4uQeVj5tqViQh7yWWGStvkEG1Zmhx6uasJtWCJziofM";
        const quote = onlyQuote(challenge({ method: "solana", request: solanaCharge({ recentBlockhash: blockhash }, { externalId: "order-7" }) }));
        expect(quote).toMatchObject({
            network: DEVNET.network,
            asset: DEVNET.asset,
            payTo: MERCHANT,
            amountAtomic: 100_000n,
            svm: { feePayer: SPONSOR, memo: "order-7", recentBlockhash: blockhash },
            mpp: { method: "solana", chainId: undefined },
        });
        const header = svmPaymentHeader(quote, "AQID", MERCHANT);
        expect(credentialOf(header.value)).toMatchObject({ source: `did:pkh:${DEVNET.network}:${MERCHANT}`, payload: { type: "transaction", transaction: "AQID" } });
        // A mainnet charge leaves the cluster unsaid; the SPL Token program is the default.
        const mainnet = onlyQuote(challenge({ method: "solana", request: solanaCharge({ network: undefined, tokenProgram: undefined }, { currency: SOLANA_USDC_NETWORKS[0]!.asset }) }));
        expect(mainnet.network).toBe(SOLANA_USDC_NETWORKS[0]!.network);
    });

    it("reads `usdc` on Solana the same, its profile requiring the token program named", () => {
        const request = { amount: "100000", currency: DEVNET.asset, recipient: MERCHANT, methodDetails: { type: "solana", solana: solanaCharge().methodDetails } };
        expect(onlyQuote(challenge({ method: "usdc", request }))).toMatchObject({ network: DEVNET.network, svm: { feePayer: SPONSOR }, mpp: { method: "usdc" } });
        const unnamed = { ...request, methodDetails: { type: "solana", solana: { ...solanaCharge().methodDetails, tokenProgram: undefined } } };
        expect(refusalOf(challenge({ method: "usdc", request: unnamed }))).toContain("not on the SPL Token program");
    });

    it("refuses what the platform would not sign: the fee left to the payer, splits, confidential transfers, SOL, Token-2022, a cluster it does not use", () => {
        expect(refusalOf(challenge({ method: "solana", request: solanaCharge({ feePayer: false, feePayerKey: undefined }) }))).toContain("leaves Solana's network fee to the payer");
        expect(refusalOf(challenge({ method: "solana", request: solanaCharge({ splits: [{ recipient: SPONSOR, amount: "10" }] }) }))).toContain("splits the price");
        expect(refusalOf(challenge({ method: "solana", request: solanaCharge({ confidential: true }) }))).toContain("confidential transfer");
        expect(refusalOf(challenge({ method: "solana", request: solanaCharge({}, { currency: "sol" }) }))).toContain("native SOL");
        expect(refusalOf(challenge({ method: "solana", request: solanaCharge({ tokenProgram: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb" }) }))).toContain("SPL Token program");
        expect(refusalOf(challenge({ method: "solana", request: solanaCharge({ network: "localnet" }) }))).toContain("a Solana cluster this wallet does not use (localnet)");
        // An unnamed token program is assumed only for Circle's USDC mints, whose program is known.
        const otherMint = solanaCharge({ tokenProgram: undefined }, { currency: SPONSOR });
        expect(refusalOf(challenge({ method: "solana", request: otherMint }))).toContain("not on the SPL Token program");
        expect(refusalOf(challenge({ method: "solana", request: solanaCharge({}, { externalId: "x".repeat(300) }) }))).toContain("longer than the 256-byte memo");
    });
});

describe("what no method of this wallet pays", () => {
    it("refuses every other method by name, saying what it would take", () => {
        const cases: readonly (readonly [string, string])[] = [
            ["evm", "keccak256(abi.encodePacked(id, realm))"],
            ["tempo", "TIP-20 tokens on the Tempo chain"],
            ["stripe", "Stripe Shared Payment Token"],
            ["card", "card network token"],
            ["lightning", "Lightning Network"],
            ["acme", '"acme" is a payment method this wallet does not know'],
        ];
        for (const [method, words] of cases) {
            const refusal = refusalOf(challenge({ method, request: usdcOnBase() }));
            expect(refusal.startsWith(`${method}/charge: `)).toBe(true);
            expect(refusal).toContain(words);
        }
    });

    it("refuses another intent, a `usdc` profile it does not hold, and a challenge it cannot read", () => {
        expect(refusalOf(challenge({ method: "usdc", intent: "session", request: usdcOnBase() }))).toBe("usdc/session: it asks for a session, and this wallet pays one-time charges only");
        const stacks = { amount: "1", currency: "ST1.usdcx", recipient: "ST3", methodDetails: { type: "stacks", stacks: {} } };
        expect(refusalOf(challenge({ method: "usdc", request: stacks }))).toContain("USDCx on Stacks");
        const gateway = { amount: "1", currency: "usdc", recipient: MERCHANT, methodDetails: { type: "gateway", gateway: {} } };
        expect(refusalOf(challenge({ method: "usdc", request: gateway }))).toContain("Circle Gateway");
        const twoProfiles = usdcOnBase({ methodDetails: { type: "evm", evm: { chainId: 8453, decimals: 6 }, solana: {} } });
        expect(refusalOf(challenge({ method: "usdc", request: twoProfiles }))).toContain("no single USDC profile");
        expect(refusalOf('Payment id="x", realm="r", method="usdc", intent="charge", request="not json"')).toBe("usdc: its request is not a base64url JSON object");
    });

    it("refuses a challenge that expired, or is bound by digest to another body than the one sent", () => {
        expect(refusalOf(challenge({ method: "usdc", request: usdcOnBase(), expires: "2026-12-21T11:59:59Z" }))).toContain("expired before it could be paid");
        const body = '{"query":"AAPL"}';
        const digest = `, digest="sha-256=:${createHash("sha256").update(body).digest("base64")}:"`;
        expect(read(challenge({ method: "usdc", request: usdcOnBase(), more: digest }), body).quotes).toHaveLength(1);
        expect(read(challenge({ method: "usdc", request: usdcOnBase(), more: digest }), '{"query":"MSFT"}').refusals[0]).toContain("another request body");
        expect(read(challenge({ method: "usdc", request: usdcOnBase(), more: ', digest="md5=:AAAA:"' }), body).refusals[0]).toContain("cannot compute");
    });

    it("says every refusal of a 402 it cannot pay at all, naming the methods it does pay", () => {
        const both = `${challenge({ method: "tempo", request: {} })}, ${challenge({ id: "ch_2", method: "stripe", request: {} })}`;
        const parsed = parseChallenge(RESOURCE, new Headers({ "www-authenticate": both }), "", { body: undefined, nowMs: NOW });
        expect(parsed.kind).toBe("unsupported");
        const reason = parsed.kind === "unsupported" ? parsed.reason : "";
        expect(reason).toContain("this endpoint charges over MPP");
        expect(reason).toContain("tempo/charge: it settles in TIP-20 tokens");
        expect(reason).toContain("stripe/charge: it charges a Stripe Shared Payment Token");
        expect(reason).toContain("It pays MPP's `usdc` method");
    });
});

describe("beside x402", () => {
    const V2 = {
        x402Version: 2,
        resource: { url: RESOURCE },
        accepts: [{ scheme: "exact", network: "eip155:8453", amount: "100000", asset: USDC_BASE, payTo: PAY_TO, maxTimeoutSeconds: 60, extra: { name: "USD Coin", version: "2" } }],
    };
    const V1 = JSON.stringify({ x402Version: 1, accepts: [{ scheme: "exact", network: "base", maxAmountRequired: "50000", asset: USDC_BASE, payTo: PAY_TO, resource: RESOURCE }] });
    const MPP = challenge({ method: "usdc", request: usdcOnBase() });

    it("reads an x402 402 exactly as before: the same quotes, and nothing else on the parse", () => {
        const v2 = parseChallenge(RESOURCE, new Headers({ "payment-required": Buffer.from(JSON.stringify(V2)).toString("base64") }), "");
        expect(Object.keys(v2)).toEqual(["kind", "quotes"]);
        const v1 = parseChallenge(RESOURCE, new Headers({ "www-authenticate": 'Bearer realm="api"' }), V1);
        expect(Object.keys(v1)).toEqual(["kind", "quotes"]);
        expect(v1.kind === "quotes" ? v1.quotes.map((quote) => quote.mpp) : []).toEqual([undefined]);
        expect(parseChallenge(RESOURCE, new Headers(), "Payment required")).toEqual({ kind: "none" });
    });

    it("prefers x402 where a 402 offers both: v2's header alone, else v1's body before the MPP challenge", () => {
        const v2 = parseChallenge(RESOURCE, new Headers({ "payment-required": Buffer.from(JSON.stringify(V2)).toString("base64"), "www-authenticate": MPP }), "", { body: undefined, nowMs: NOW });
        expect(v2.kind === "quotes" ? v2.quotes.map((quote) => quote.mpp?.method ?? "x402") : []).toEqual(["x402"]);
        const v1 = parseChallenge(RESOURCE, new Headers({ "www-authenticate": MPP }), V1, { body: undefined, nowMs: NOW });
        expect(v1.kind === "quotes" ? v1.quotes.map((quote) => (quote.mpp === undefined ? `x402 v${quote.x402Version}` : quote.mpp.method)) : []).toEqual(["x402 v1", "usdc"]);
        expect(v1.kind === "quotes" ? v1.refused : undefined).toEqual([]);
    });

    it("reads an x402 settlement from its own header, and an MPP one from its receipt or its refusal", () => {
        const x402 = parseChallenge(RESOURCE, new Headers(), V1);
        const x402Quote = x402.kind === "quotes" ? x402.quotes[0]! : undefined;
        const response = new Headers({ "payment-response": Buffer.from(JSON.stringify({ success: true, transaction: "0xdead", network: "base" })).toString("base64") });
        expect(x402Quote === undefined ? undefined : settlementOf(x402Quote, 200, response, "")).toEqual({ success: true, transaction: "0xdead", network: "base", errorReason: undefined });
        const quote = onlyQuote(MPP);
        const hash = `0x${"3c".repeat(32)}`;
        const receipt = (body: unknown) => new Headers({ "payment-receipt": Buffer.from(JSON.stringify(body)).toString("base64url") });
        expect(mppSettlement(quote, 200, receipt({ status: "success", method: "usdc", reference: hash, timestamp: "2026-12-21T12:00:04Z" }), "")).toEqual({
            success: true,
            transaction: hash,
            network: "eip155:8453",
            errorReason: undefined,
        });
        // A reference that is no transaction on the wallet's chain is not passed off as one.
        expect(mppSettlement(quote, 200, receipt({ status: "success", reference: "pi_3Nk" }), "")?.transaction).toBeUndefined();
        expect(mppSettlement(quote, 200, new Headers(), "")).toBeUndefined();
        const problem = JSON.stringify({ type: "https://paymentauth.org/problems/verification-failed", title: "Verification failed", detail: "signature does not recover" });
        expect(mppSettlement(quote, 402, new Headers(), problem)).toMatchObject({
            success: false,
            errorReason: "the endpoint answered 402 to the paid retry (verification-failed: signature does not recover)",
        });
    });
});
