import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { z } from "zod";
import { AmountMinorSchema, CardRailSchema, CurrencySchema } from "../cards/card-purchase.js";
import { canonicalBytes } from "../s2s/canonical.js";
import { normalizeUsd } from "../x402.js";

/* WHAT AN OWNER'S YES ON THE WALLET BINDS TO (2026-12-21). The platform signs a payment above the owner's "pay without
 * asking" ceiling only against an approval the owner made on the platform itself, from their signed-in browser or phone
 * (api `wallet.approve`), never against a sandbox's word that somebody clicked. An approval names exactly one subject:
 * the digest below. The editor computes it from what the card showed, the platform computes it again from what it is
 * asked to sign, and the two must agree, so a yes on "$0.10 to api.example.com" can never release "$5 to anyone".
 *
 * Where the owner asked for a passkey on payments, the same digest is the `digest` of a passkey co-signature
 * (s2s/passkey-cosign.ts), so the assertion proves this person approved this subject and nothing else.
 *
 * (2026-12-21) A card purchase is a subject of its own: this rail, this merchant's host, this amount in this currency
 * (protocol/cards/card-purchase.ts). The platform issues one card per approval of it, limited to that amount plus its buffer. */

const USD = /^\d+(\.\d{1,6})?$/;

export const WalletApprovalSubjectSchema = z.discriminatedUnion("kind", [
    z
        .object({
            kind: z.literal("payment"),
            network: z.string().min(1).describe("CAIP-2 network the payment moves on."),
            payTo: z.string().min(1).max(200).describe("The recipient, verbatim off the endpoint's challenge."),
            amountUsd: z.string().regex(USD).describe("The exact price, USD."),
            host: z.string().min(1).max(253).describe("The paid endpoint's host name, as the daemon normalised it."),
        })
        .describe("One x402 payment: this much, to this recipient, for this host, on this network."),
    z
        .object({
            kind: z.literal("withdraw"),
            network: z.string().min(1),
            to: z.string().min(1).max(200).describe("The owner's own address the balance goes to."),
            amountUsd: z.string().regex(USD),
        })
        .describe("Money leaving the wallet for an address of the owner's."),
    z
        .object({
            kind: z.literal("card"),
            rail: CardRailSchema,
            merchantHost: z.string().min(1).max(253).describe("The merchant's host, as protocol/cards/card-purchase.ts merchantHostOf spells it."),
            amountMinor: AmountMinorSchema.describe("The approved amount, in the currency's minor unit."),
            currency: CurrencySchema,
        })
        .describe("One card purchase: a card on this rail, for this merchant, for this amount in this currency."),
    z
        .object({
            kind: z.literal("pin"),
            credentialId: z.string().min(1).max(512).describe("The passkey being pinned as a wallet approver."),
        })
        .describe("Proof of holding a passkey while pinning it as an approver."),
]);
export type WalletApprovalSubject = z.infer<typeof WalletApprovalSubjectSchema>;

// One spelling per subject: hex addresses and hosts lowercased, amounts normalised, so "0xAB…"/"0xab…" and "1.5"/"1.50"
// are the same approval. A Solana or other base58 recipient keeps its case, which is significant there.
const spelled = (subject: WalletApprovalSubject) => {
    const address = (value: string): string => (/^0x[0-9a-fA-F]+$/.test(value) ? value.toLowerCase() : value);
    switch (subject.kind) {
        case "payment":
            return {
                kind: "payment",
                network: subject.network,
                payTo: address(subject.payTo),
                amountUsd: normalizeUsd(subject.amountUsd),
                host: subject.host.toLowerCase().replace(/\.$/, ""),
            };
        case "withdraw":
            return { kind: "withdraw", network: subject.network, to: address(subject.to), amountUsd: normalizeUsd(subject.amountUsd) };
        case "card":
            return {
                kind: "card",
                rail: subject.rail,
                merchantHost: subject.merchantHost.toLowerCase().replace(/\.$/, ""),
                amountMinor: subject.amountMinor,
                currency: subject.currency.toLowerCase(),
            };
        case "pin":
            return { kind: "pin", credentialId: subject.credentialId };
    }
};

// SHA-256 over the canonical JSON of `{ v: 1, purpose, ...subject }`, hex: what an approval is keyed by and what a
// passkey co-signature's `digest` must be.
export const WALLET_APPROVAL_PURPOSE = "intentic-wallet/1";
export const walletApprovalDigest = (subject: WalletApprovalSubject): string =>
    bytesToHex(sha256(canonicalBytes({ v: 1, purpose: WALLET_APPROVAL_PURPOSE, ...spelled(subject) })));
