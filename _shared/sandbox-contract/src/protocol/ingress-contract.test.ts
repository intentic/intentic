import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { hybridPublicKeyOf, hybridSigningKeyOf, newHybridSigningKey } from "../policy/platform-tokens/hybrid-token.js";
import { mintOwnerTicketPq } from "../policy/owner-ticket.js";
import {
    hostOwnerId,
    type ReachabilityGrant,
    mintReachabilityGrant,
    mintReachabilityGrantPq,
    verifyAnyReachabilityGrant,
    verifyReachabilityGrant,
    verifyReachabilityGrantPq,
} from "./ingress-contract.js";

// The edge's rules as both implementations must answer them; the Rust edge reads the same file. Its grants were minted
// by a throwaway pair whose private half was never kept, so a new grant case takes a new pair and every token again. Its
// `ig2` cases (`publicKeyPq`, `grantsPq`) come from scripts/write-grant-vectors.mjs, which writes them again at will.
const FIXTURE = JSON.parse(readFileSync(new URL("./ingress-contract.fixture.json", import.meta.url), "utf8")) as {
    readonly publicKey: string;
    readonly grants: readonly { readonly token: string; readonly claim: ReachabilityGrant | null }[];
    readonly publicKeyPq: string;
    readonly grantsPq: readonly { readonly token: string; readonly claim: ReachabilityGrant | null }[];
    readonly owners: readonly { readonly host: string; readonly owner: string | null }[];
};

const pemPair = (): { privateKey: string; publicKey: string } => {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    return {
        privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
        publicKey: publicKey.export({ type: "spki", format: "pem" }).toString(),
    };
};

const SANDBOX_ID = "abc123def456";

describe("reachability grant", () => {
    it("round-trips through mint and verify", () => {
        const keys = pemPair();
        const token = mintReachabilityGrant(keys.privateKey, SANDBOX_ID, 1_700_000_000_123);
        expect(verifyReachabilityGrant(keys.publicKey, token)).toEqual({ sandboxId: SANDBOX_ID, issuedAt: 1_700_000_000 });
    });

    it("refuses a grant signed by another key", () => {
        const token = mintReachabilityGrant(pemPair().privateKey, SANDBOX_ID, Date.now());
        expect(verifyReachabilityGrant(pemPair().publicKey, token)).toBeUndefined();
    });

    it("refuses a tampered payload", () => {
        const keys = pemPair();
        const token = mintReachabilityGrant(keys.privateKey, SANDBOX_ID, Date.now());
        const [prefix, , signature] = token.split(".");
        const forged = Buffer.from(JSON.stringify({ sub: "000000000000", iat: 1 }), "utf8").toString("base64url");
        expect(verifyReachabilityGrant(keys.publicKey, `${prefix}.${forged}.${signature}`)).toBeUndefined();
    });

    it("answers every grant in the shared fixture as it states, and garbage with undefined rather than a throw", () => {
        // Both verdicts, so the loop below can never pass by holding only one kind of case.
        expect(new Set<string>(FIXTURE.grants.map(({ claim }) => (claim === null ? "refused" : "accepted")))).toEqual(new Set(["accepted", "refused"]));
        for (const { token, claim } of FIXTURE.grants) {
            expect({ token, claim: verifyReachabilityGrant(FIXTURE.publicKey, token) ?? null }).toEqual({ token, claim });
        }
    });

    it("refuses to mint for something that is not a sandbox id", () => {
        expect(() => mintReachabilityGrant(pemPair().privateKey, "not-an-id", Date.now())).toThrow(/12-hex/);
        expect(() => mintReachabilityGrantPq(hybridSigningKeyOf(newHybridSigningKey()), "not-an-id", Date.now())).toThrow(/12-hex/);
    });
});

describe("hybrid reachability grant (ig2)", () => {
    const keys = hybridSigningKeyOf(newHybridSigningKey());
    const classical = pemPair();
    const both = { publicKey: classical.publicKey, publicKeyPq: keys.public };

    it("round-trips through mint and verify, three parts under its own prefix", () => {
        const token = mintReachabilityGrantPq(keys, SANDBOX_ID, 1_700_000_000_123);
        expect(token.split(".").map((part, index) => (index === 0 ? part : part.length > 0))).toEqual(["ig2", true, true]);
        expect(verifyReachabilityGrantPq(keys.public, token)).toEqual({ sandboxId: SANDBOX_ID, issuedAt: 1_700_000_000 });
        expect(verifyAnyReachabilityGrant(both, token)).toEqual({ sandboxId: SANDBOX_ID, issuedAt: 1_700_000_000 });
    });

    it("leaves ig1 verifying beside it, and each version only with its own key", () => {
        const v1 = mintReachabilityGrant(classical.privateKey, SANDBOX_ID, 1_700_000_000_000);
        const v2 = mintReachabilityGrantPq(keys, SANDBOX_ID, 1_700_000_000_000);
        expect(verifyAnyReachabilityGrant(both, v1)).toEqual({ sandboxId: SANDBOX_ID, issuedAt: 1_700_000_000 });
        expect(verifyReachabilityGrant(classical.publicKey, v2)).toBeUndefined();
        expect(verifyReachabilityGrantPq(keys.public, v1)).toBeUndefined();
        // A verifier without the hybrid key refuses ig2 rather than reading it as anything else.
        expect(verifyAnyReachabilityGrant({ publicKey: classical.publicKey }, v2)).toBeUndefined();
    });

    it("refuses another key, a tampered payload, and another kind's signature by the same key", () => {
        const token = mintReachabilityGrantPq(keys, SANDBOX_ID, Date.now());
        expect(verifyReachabilityGrantPq(hybridSigningKeyOf(newHybridSigningKey()).public, token)).toBeUndefined();
        const [prefix, , signature] = token.split(".");
        const forged = Buffer.from(JSON.stringify({ sub: "000000000000", iat: 1 }), "utf8").toString("base64url");
        expect(verifyReachabilityGrantPq(keys.public, `${prefix}.${forged}.${signature}`)).toBeUndefined();
        // An owner ticket signs a payload of the same shape under its own domain: renamed, it is still no grant.
        const ticket = mintOwnerTicketPq(keys, { sandboxId: SANDBOX_ID, email: "o@x.dev", issuedAtMs: Date.now() });
        expect(verifyReachabilityGrantPq(keys.public, ticket.replace(/^ot2/u, "ig2"))).toBeUndefined();
    });

    it("answers every ig2 case in the shared fixture as it states, with both keys held", () => {
        const fixtureKeys = { publicKey: FIXTURE.publicKey, publicKeyPq: hybridPublicKeyOf(FIXTURE.publicKeyPq) };
        // Lengths, not toMatchObject: Bun's asymmetric matcher on these Buffer views left the key unusable afterwards.
        expect([fixtureKeys.publicKeyPq?.ed25519.length, fixtureKeys.publicKeyPq?.pq.length]).toEqual([32, 2592]);
        expect(new Set<string>(FIXTURE.grantsPq.map(({ claim }) => (claim === null ? "refused" : "accepted")))).toEqual(new Set(["accepted", "refused"]));
        for (const { token, claim } of [...FIXTURE.grants, ...FIXTURE.grantsPq]) {
            expect({ token, claim: verifyAnyReachabilityGrant(fixtureKeys, token) ?? null }).toEqual({ token, claim });
        }
    });
});

describe("hostOwnerId", () => {
    it("owns every host in the shared fixture as it states, port or not", () => {
        for (const { host, owner } of FIXTURE.owners) {
            expect({ host, owner: hostOwnerId(host) ?? null }).toEqual({ host, owner });
        }
    });
});
