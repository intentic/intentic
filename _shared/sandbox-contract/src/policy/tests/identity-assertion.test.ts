import { generateKeyPairSync, verify } from "node:crypto";
import {
    IDENTITY_ASSERTION_MAX_TTL_MS,
    IDENTITY_ASSERTION_TTL_MS,
    isIdentityAssertion,
    isIdentityAssertionPq,
    mintIdentityAssertion,
    mintIdentityAssertionPq,
    verifyIdentityAssertion,
    verifyIdentityAssertionPq,
} from "../identity-assertion.js";
import { hybridSigningKeyOf, newHybridSigningKey } from "../platform-tokens/hybrid-token.js";
import { mintOwnerTicket, mintOwnerTicketPq, publicKeyPemOf, verifyOwnerTicket } from "../owner-ticket.js";
import { mintSandboxPass, mintSandboxPassPq } from "../../protocol/doors/sandbox-pass.js";
import { mintReachabilityGrant } from "../../protocol/ingress-contract.js";

// PEM strings straight from the generator, the form the platform's env and the machine's env carry.
const pemPair = (): { privateKey: string; publicKey: string } =>
    generateKeyPairSync("ed25519", { publicKeyEncoding: { type: "spki", format: "pem" }, privateKeyEncoding: { type: "pkcs8", format: "pem" } });
const { privateKey: privatePem, publicKey: publicPem } = pemPair();
const NOW = 1_800_000_000_000;
const SANDBOX = "0123456789ab";

const mint = (overrides: Partial<Parameters<typeof mintIdentityAssertion>[1]> = {}): string =>
    mintIdentityAssertion(privatePem, { sandboxId: SANDBOX, email: "Ada@Example.org", method: "email", issuedAtMs: NOW, ...overrides });

describe("identity assertion", () => {
    it("round-trips the claim, lowercased, and expires when it says", () => {
        const assertion = mint();
        expect(isIdentityAssertion(assertion)).toBe(true);
        expect(verifyIdentityAssertion(publicPem, assertion, NOW + 1_000)).toEqual({
            sandboxId: SANDBOX,
            email: "ada@example.org",
            method: "email",
            issuedAt: NOW / 1000,
            expiresAt: (NOW + IDENTITY_ASSERTION_TTL_MS) / 1000,
            nonce: expect.stringMatching(/^[A-Za-z0-9_-]{22}$/),
        });
        expect(verifyIdentityAssertion(publicPem, assertion, NOW + IDENTITY_ASSERTION_TTL_MS)).toBeUndefined();
        // Every mint has its own nonce, so a daemon can spend each once.
        expect(verifyIdentityAssertion(publicPem, mint(), NOW)?.nonce).not.toBe(verifyIdentityAssertion(publicPem, mint(), NOW)?.nonce);
    });

    it("verifies against the public half derived from the platform's private key", () => {
        expect(verifyIdentityAssertion(publicKeyPemOf(privatePem), mint({ method: "google" }), NOW)).toMatchObject({ method: "google" });
    });

    it("refuses another key's signature, a tampered claim, and garbage", () => {
        const other = pemPair().publicKey;
        const assertion = mint();
        expect(verifyIdentityAssertion(other, assertion, NOW)).toBeUndefined();
        const [prefix, , signature] = assertion.split(".");
        const forged = Buffer.from(
            JSON.stringify({ v: 1, sub: SANDBOX, email: "eve@example.org", amr: "email", iat: NOW / 1000, exp: NOW / 1000 + 60, jti: "x".repeat(22) }),
        ).toString("base64url");
        expect(verifyIdentityAssertion(publicPem, `${prefix}.${forged}.${signature}`, NOW)).toBeUndefined();
        expect(verifyIdentityAssertion(publicPem, "pa1.not.base64", NOW)).toBeUndefined();
        expect(verifyIdentityAssertion(publicPem, `${assertion}.extra`, NOW)).toBeUndefined();
        expect(isIdentityAssertion("ot1.x.y")).toBe(false);
    });

    it("refuses a claim issued more than a minute ahead of the daemon's clock", () => {
        expect(verifyIdentityAssertion(publicPem, mint({ issuedAtMs: NOW + 61_000 }), NOW)).toBeUndefined();
        expect(verifyIdentityAssertion(publicPem, mint({ issuedAtMs: NOW + 59_000 }), NOW)).toMatchObject({ email: "ada@example.org" });
    });

    /* One key could sign tickets and assertions if an operator reused it; neither may pass as the other. */
    it("is never an owner ticket, and an owner ticket is never an assertion", () => {
        const ticket = mintOwnerTicket(privatePem, { sandboxId: SANDBOX, email: "ada@example.org", issuedAtMs: NOW });
        expect(verifyIdentityAssertion(publicPem, ticket, NOW)).toBeUndefined();
        expect(verifyIdentityAssertion(publicPem, `pa1.${ticket.slice("ot1.".length)}`, NOW)).toBeUndefined();
        expect(verifyOwnerTicket(publicPem, mint(), NOW)).toBeUndefined();
    });

    // Daemons and edges already out there check these bytes, so changing mint and verify together would still lock them out.
    it.each([
        ["pa1", mint(), "pa1."],
        ["sp1", mintSandboxPass(privatePem, { from: SANDBOX, fromName: "ops", to: "ba9876543210", project: "p", issuedAtMs: NOW }), "sp1."],
        ["ig1", mintReachabilityGrant(privatePem, SANDBOX, NOW), ""],
        ["ot1", mintOwnerTicket(privatePem, { sandboxId: SANDBOX, email: "ada@example.org", issuedAtMs: NOW }), ""],
    ])("a version-1 %s token signs its payload behind the prefix its readers expect", (kind, token, signedPrefix) => {
        const [prefix, payload = "", signature = ""] = token.split(".");
        expect(prefix).toBe(kind);
        const signed = Buffer.concat([Buffer.from(signedPrefix), Buffer.from(payload, "base64url")]);
        expect(verify(null, signed, publicPem, Buffer.from(signature, "base64url"))).toBe(true);
    });

    it("refuses to mint for anything but a real sandbox id, an address, and a short life", () => {
        expect(() => mint({ sandboxId: "nope" })).toThrow("12-hex sandbox id");
        expect(() => mint({ email: " " })).toThrow("names an address");
        expect(() => mint({ ttlMs: IDENTITY_ASSERTION_MAX_TTL_MS + 1 })).toThrow("lives at most");
        expect(() => mint({ ttlMs: 0 })).toThrow("lives at most");
    });
});

describe("hybrid identity assertion (pa2)", () => {
    const keys = hybridSigningKeyOf(newHybridSigningKey());
    const mintPq = (overrides: Partial<Parameters<typeof mintIdentityAssertionPq>[1]> = {}): string =>
        mintIdentityAssertionPq(keys, { sandboxId: SANDBOX, email: "Ada@Example.org", method: "email", issuedAtMs: NOW, ...overrides });

    it("round-trips the same claim as version 1, under its own prefix", () => {
        const assertion = mintPq();
        expect([assertion.split(".").length, isIdentityAssertion(assertion), isIdentityAssertionPq(assertion), isIdentityAssertionPq(mint())]).toEqual([3, true, true, false]);
        expect(verifyIdentityAssertionPq(keys.public, assertion, NOW + 1_000)).toEqual({
            sandboxId: SANDBOX,
            email: "ada@example.org",
            method: "email",
            issuedAt: NOW / 1000,
            expiresAt: (NOW + IDENTITY_ASSERTION_TTL_MS) / 1000,
            nonce: expect.stringMatching(/^[A-Za-z0-9_-]{22}$/),
        });
        expect(verifyIdentityAssertionPq(keys.public, assertion, NOW + IDENTITY_ASSERTION_TTL_MS)).toBeUndefined();
        expect(verifyIdentityAssertionPq(keys.public, mintPq({ issuedAtMs: NOW + 61_000 }), NOW)).toBeUndefined();
    });

    it("leaves version 1 verifying, and neither version passes for the other", () => {
        expect(verifyIdentityAssertion(publicPem, mint(), NOW)).toMatchObject({ email: "ada@example.org" });
        expect(verifyIdentityAssertion(publicPem, mintPq(), NOW)).toBeUndefined();
        expect(verifyIdentityAssertionPq(keys.public, mint(), NOW)).toBeUndefined();
        expect(verifyIdentityAssertionPq(keys.public, `pa2.${mint().slice("pa1.".length)}`, NOW)).toBeUndefined();
    });

    it("refuses another key, a tampered claim, and the same key's ticket or pass renamed", () => {
        const assertion = mintPq();
        expect(verifyIdentityAssertionPq(hybridSigningKeyOf(newHybridSigningKey()).public, assertion, NOW)).toBeUndefined();
        const [prefix, , signature] = assertion.split(".");
        const forged = Buffer.from(
            JSON.stringify({ v: 1, sub: SANDBOX, email: "eve@example.org", amr: "email", iat: NOW / 1000, exp: NOW / 1000 + 60, jti: "x".repeat(22) }),
        ).toString("base64url");
        expect(verifyIdentityAssertionPq(keys.public, `${prefix}.${forged}.${signature}`, NOW)).toBeUndefined();
        expect(verifyIdentityAssertionPq(keys.public, `${assertion}.extra`, NOW)).toBeUndefined();
        const ticket = mintOwnerTicketPq(keys, { sandboxId: SANDBOX, email: "ada@example.org", issuedAtMs: NOW });
        expect(verifyIdentityAssertionPq(keys.public, ticket.replace(/^ot2/u, "pa2"), NOW)).toBeUndefined();
        const pass = mintSandboxPassPq(keys, { from: SANDBOX, fromName: "a", to: "ba9876543210", project: "p", issuedAtMs: NOW });
        expect(verifyIdentityAssertionPq(keys.public, pass.replace(/^sp2/u, "pa2"), NOW)).toBeUndefined();
    });
});
