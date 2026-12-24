import { readFileSync } from "node:fs";
import { join } from "node:path";
import { packageRoot } from "@intentic/constants/node";
import { ADMIN_GRANT_PQ_DOMAIN, ADMIN_GRANT_TTL_MS, adminGrantHolds, commandSha256, SignedAdminRunGrantSchema, signAdminGrant } from "../admin/admin-grant.js";
import { newSignKeyPair, signPqPublicKey, signPqWith, sigPqHolds, withSignPq } from "../keyring-seal.js";

// The bytes intentic-remoted's service verifies (src/service/admin.blood holds the same vector): a grant from this signer
// must read there, and one from a fixed key must read here exactly as it reads there.

const VECTOR = {
    publicKey: "6kpsY-KcUgq-9VB7Ey7F-ZVHdq6-vnuSQh7qaRRG0iw",
    privateKey: "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc",
    command: "Get-Service Spooler | Format-List *",
    signed: {
        payload:
            "eyJraW5kIjoiYWRtaW4tcnVuIiwiY29tbWFuZFNoYTI1NiI6ImYxOGFkOWRjYjAyZmNjZjAxNjZiZWVhNTlhYmQ5ZTMyNTQxZTgyY2IyNTY3Y2QwMzk1OWJkYTgwOGIxNGQ3YmUiLCJub25jZSI6IkFBRUNBd1FGQmdjSUNRb0xEQTBPRHciLCJpc3N1ZWRBdCI6MTc5NTQwMDAwMDAwMCwiZXhwaXJlc0F0IjoxNzk1NDAwMzAwMDAwfQ",
        sig: "iAcYj9YGvrU8kmaA5a3oStMqlGb31HSVKboBDqD2aXLnl2SFhucx8K4mI_1N3JTZjmntUy3kmDWSNorKoz82CQ",
    },
};

// The same grant signed both ways by the vector's pair completed with an hsig/1 seed: golden/admin-grant.json, written by
// scripts/write-admin-grant-golden.mjs, which remoted's tests read too.
// SAFETY: the file is written only by that script, in this shape; a field it lacks fails a test below.
const HYBRID = JSON.parse(readFileSync(join(packageRoot(import.meta.url), "golden", "admin-grant.json"), "utf8")) as {
    publicKey: string;
    privateKey: string;
    pq: string;
    publicKeyPq: string;
    command: string;
    nonce: string;
    issuedAt: number;
    signed: { payload: string; sig: string; sigPq: string };
};

test("the signer makes, byte for byte, the vector the service is tested against", () => {
    expect(commandSha256(VECTOR.command)).toBe("f18ad9dcb02fccf0166beea59abd9e32541e82cb2567cd03959bda808b14d7be");
    expect(signAdminGrant(VECTOR, VECTOR.command, "AAECAwQFBgcICQoLDA0ODw", 1_795_400_000_000)).toEqual(VECTOR.signed);
    expect(adminGrantHolds(VECTOR.publicKey, VECTOR.signed, VECTOR.command, 1_795_400_100_000)).toBe(true);
});

test("a grant holds for its own command, under its own key, until it expires", () => {
    const pair = newSignKeyPair();
    const signed = signAdminGrant(pair, "diskpart /s compact.txt", "AAECAwQFBgcICQoLDA0ODw", 1000);
    expect(adminGrantHolds(pair.publicKey, signed, "diskpart /s compact.txt", 2000)).toBe(true);
    expect(adminGrantHolds(pair.publicKey, signed, "diskpart /s other.txt", 2000)).toBe(false);
    expect(adminGrantHolds(newSignKeyPair().publicKey, signed, "diskpart /s compact.txt", 2000)).toBe(false);
    expect(adminGrantHolds(pair.publicKey, signed, "diskpart /s compact.txt", 1000 + ADMIN_GRANT_TTL_MS + 1)).toBe(false);
});

test("no grant lives longer than five minutes", () => {
    expect(() => signAdminGrant(newSignKeyPair(), "x", "AAECAwQFBgcICQoLDA0ODw", 0, ADMIN_GRANT_TTL_MS + 1)).toThrow(/at most 300 s/);
});

describe("post-quantum grants (hsig/1)", () => {
    test("the golden hybrid grant is the classical vector's, with an hsig/1 signature the signer's key verifies", () => {
        expect(HYBRID.publicKey).toBe(VECTOR.publicKey);
        expect(HYBRID.signed.payload).toBe(VECTOR.signed.payload);
        expect(HYBRID.signed.sig).toBe(VECTOR.signed.sig);
        expect(signPqPublicKey(HYBRID)).toBe(HYBRID.publicKeyPq);
        expect(SignedAdminRunGrantSchema.parse(HYBRID.signed)).toEqual(HYBRID.signed);
        expect(adminGrantHolds(HYBRID.publicKey, HYBRID.signed, HYBRID.command, 1_795_400_100_000, HYBRID.publicKeyPq)).toBe(true);
        // What this signer makes now from the same pair: the same payload and Ed25519 signature, and a hedged hsig/1 one
        // (fresh randomness each time) that verifies the same.
        const fresh = signAdminGrant(HYBRID, HYBRID.command, HYBRID.nonce, HYBRID.issuedAt);
        expect({ payload: fresh.payload, sig: fresh.sig }).toEqual(VECTOR.signed);
        expect(sigPqHolds(HYBRID.publicKeyPq, ADMIN_GRANT_PQ_DOMAIN, Buffer.from(fresh.payload, "base64url"), fresh.sigPq ?? "")).toBe(true);
    });

    test("a signing pair with its post-quantum half always signs both ways: a service from before reads only `sig`", () => {
        const pair = newSignKeyPair();
        const signed = signAdminGrant(pair, "diskpart /s compact.txt", "AAECAwQFBgcICQoLDA0ODw", 1000);
        expect(signed.sigPq).toHaveLength(6255);
        expect(adminGrantHolds(pair.publicKey, signed, "diskpart /s compact.txt", 2000)).toBe(true);
        expect(adminGrantHolds(pair.publicKey, signed, "diskpart /s compact.txt", 2000, signPqPublicKey(pair))).toBe(true);
    });

    test("once the service pinned the hsig/1 key, a grant without its signature, or with one that does not verify, is refused", () => {
        const pq = HYBRID.publicKeyPq;
        const now = 1_795_400_100_000;
        expect(adminGrantHolds(HYBRID.publicKey, VECTOR.signed, HYBRID.command, now, pq)).toBe(false);
        const sigPq = Buffer.from(HYBRID.signed.sigPq, "base64url");
        sigPq[sigPq.length - 1] = (sigPq.at(-1) ?? 0) ^ 1;
        expect(adminGrantHolds(HYBRID.publicKey, { ...HYBRID.signed, sigPq: sigPq.toString("base64url") }, HYBRID.command, now, pq)).toBe(false);
        // Another hsig/1 key for the same Ed25519 key, and one made for a keyring grant over the same payload.
        const other = signPqPublicKey(withSignPq({ publicKey: HYBRID.publicKey, privateKey: HYBRID.privateKey }));
        expect(adminGrantHolds(HYBRID.publicKey, HYBRID.signed, HYBRID.command, now, other)).toBe(false);
        const asKeyring = signPqWith(HYBRID, "keyring-grant", Buffer.from(HYBRID.signed.payload, "base64url")) ?? "";
        expect(adminGrantHolds(HYBRID.publicKey, { ...HYBRID.signed, sigPq: asKeyring }, HYBRID.command, now, pq)).toBe(false);
    });
});
