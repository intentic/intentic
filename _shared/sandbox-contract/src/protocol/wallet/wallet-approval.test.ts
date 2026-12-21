import { WalletApprovalSubjectSchema, walletApprovalDigest } from "./wallet-approval.js";

const payment = { kind: "payment", network: "eip155:8453", payTo: "0xAbCdEf0000000000000000000000000000000001", amountUsd: "0.1", host: "API.Example.com." } as const;

it("keys one payment by one digest however its fields are spelled", () => {
    const digest = walletApprovalDigest(payment);
    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    expect(walletApprovalDigest({ ...payment, payTo: payment.payTo.toLowerCase(), amountUsd: "0.100000", host: "api.example.com" })).toBe(digest);
});

it("never lets an approval for one payment read as another", () => {
    const digest = walletApprovalDigest(payment);
    expect(walletApprovalDigest({ ...payment, amountUsd: "0.11" })).not.toBe(digest);
    expect(walletApprovalDigest({ ...payment, payTo: "0xAbCdEf0000000000000000000000000000000002" })).not.toBe(digest);
    expect(walletApprovalDigest({ ...payment, host: "evil.example.com" })).not.toBe(digest);
    expect(walletApprovalDigest({ ...payment, network: "eip155:84532" })).not.toBe(digest);
    expect(walletApprovalDigest({ kind: "withdraw", network: payment.network, to: payment.payTo, amountUsd: "0.1" })).not.toBe(digest);
});

it("keeps a base58 recipient's case, where case is the address", () => {
    const solana = { ...payment, network: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", payTo: "7EcDhSYGxXyscszYEp35KHN8vvw3svAuLKTzXwCFLtV" };
    expect(walletApprovalDigest(solana)).not.toBe(walletApprovalDigest({ ...solana, payTo: solana.payTo.toLowerCase() }));
});

it("parses the subjects it names and refuses an amount that is not dollars", () => {
    expect(WalletApprovalSubjectSchema.safeParse(payment).success).toBe(true);
    expect(WalletApprovalSubjectSchema.safeParse({ ...payment, amountUsd: "1e3" }).success).toBe(false);
});

const card = { kind: "card", rail: "issuing", merchantHost: "Shop.Example.com.", amountMinor: 2340, currency: "EUR" } as const;

it("keys one card purchase by one digest however its host and currency are spelled", () => {
    const digest = walletApprovalDigest(card);
    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    expect(walletApprovalDigest({ ...card, merchantHost: "shop.example.com", currency: "eur" })).toBe(digest);
});

it("never lets an approval of one card purchase read as another", () => {
    const digest = walletApprovalDigest(card);
    expect(walletApprovalDigest({ ...card, amountMinor: 2341 })).not.toBe(digest);
    expect(walletApprovalDigest({ ...card, currency: "usd" })).not.toBe(digest);
    expect(walletApprovalDigest({ ...card, merchantHost: "evil.example.com" })).not.toBe(digest);
    expect(walletApprovalDigest({ ...card, rail: "link" })).not.toBe(digest);
    expect(walletApprovalDigest({ kind: "payment", network: "eip155:8453", payTo: "shop.example.com", amountUsd: "23.40", host: "shop.example.com" })).not.toBe(digest);
});

it("parses a card subject in minor units and refuses a fractional or absent amount", () => {
    expect(WalletApprovalSubjectSchema.parse(card)).toEqual({ ...card, currency: "eur" });
    expect(WalletApprovalSubjectSchema.safeParse({ ...card, amountMinor: 23.4 }).success).toBe(false);
    expect(WalletApprovalSubjectSchema.safeParse({ ...card, amountMinor: 0 }).success).toBe(false);
    expect(WalletApprovalSubjectSchema.safeParse({ ...card, currency: "euro" }).success).toBe(false);
    expect(WalletApprovalSubjectSchema.safeParse({ ...card, rail: "paypal" }).success).toBe(false);
});
