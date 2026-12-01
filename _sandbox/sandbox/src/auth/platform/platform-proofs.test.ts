import { generateKeyPairSync } from "node:crypto";
import { mintIdentityAssertionPq } from "@intentic/sandbox-contract/identity-assertion";
import { mintOwnerTicket, mintOwnerTicketPq } from "@intentic/sandbox-contract/owner-ticket";
import { hybridPublicKeyText, hybridSigningKeyOf, newHybridSigningKey } from "@intentic/sandbox-contract/policy/platform-tokens/hybrid-token";
import { sandboxIdFromToken } from "@intentic/sandbox-contract/tunnel-ids";
import { createPlatformHybridKey, refusesClassical } from "./platform-hybrid-key.js";
import { createPlatformIdentityKey, type StoredIdentityKey } from "./platform-identity-key.js";
import { identityAssertionVerifier, ownerTicketVerifier, PlatformKeyUnknownError, platformProofsOf } from "./platform-proofs.js";

// The platform's hybrid tokens on the daemon's side (2026-12-01): each verifies against the hybrid key, and the
// classical form is refused exactly when an announce has pinned that key, never on the env's word alone.

const SANDBOX = "0123456789ab";
const hybrid = hybridSigningKeyOf(newHybridSigningKey());
const pemPair = () => generateKeyPairSync("ed25519", { publicKeyEncoding: { type: "spki", format: "pem" }, privateKeyEncoding: { type: "pkcs8", format: "pem" } });

// The file on /history, in memory.
const keptKey = (held?: string): StoredIdentityKey => {
    let file = held;
    return {
        read: async () => file,
        write: async (text) => {
            file = text;
        },
    };
};

// Lets the boot read of the kept key land, as a real file read does before the first sign-in.
const landed = async (): Promise<void> => {
    for (let turn = 0; turn < 3; turn++) {
        // draining microtasks one turn at a time is the point
        await Promise.resolve();
    }
};

describe("the hybrid identity key", () => {
    it("pins on an announce or on the key an announce kept, never on the env's key alone", async () => {
        const text = hybridPublicKeyText(hybrid.public);
        const fromEnv = createPlatformHybridKey(text, { stored: keptKey() });
        await landed();
        expect([fromEnv.current()?.pq.length, fromEnv.announced(), refusesClassical(fromEnv, true)]).toEqual([2592, false, false]);
        fromEnv.learn(text);
        expect([fromEnv.announced(), refusesClassical(fromEnv, true), refusesClassical(fromEnv, false)]).toEqual([true, true, false]);

        const restarted = createPlatformHybridKey("", { stored: keptKey(text) });
        await landed();
        expect([restarted.current()?.ed25519.length, refusesClassical(restarted, true)]).toEqual([32, true]);
    });

    it("ignores text that is not an hsig/1 public key, and pins on nothing", async () => {
        const key = createPlatformHybridKey("AAAA", { stored: keptKey("not a key") });
        await landed();
        key.learn(pemPair().publicKey);
        expect([key.current(), key.announced()]).toEqual([undefined, false]);
    });
});

describe("the hybrid identity assertion", () => {
    const mint = (sandboxId = SANDBOX) => mintIdentityAssertionPq(hybrid, { sandboxId, email: "ada@example.org", method: "email", issuedAtMs: Date.now() });

    it("verifies against the hybrid key and is spent once, and waits for that key like the classical one", async () => {
        const verify = identityAssertionVerifier({ key: async () => pemPair().publicKey, keyPq: async () => hybrid.public, sandboxId: SANDBOX });
        const assertion = mint();
        await expect(verify(assertion)).resolves.toEqual({ email: "ada@example.org" });
        await expect(verify(assertion)).rejects.toThrow("already spent");
        await expect(identityAssertionVerifier({ key: async () => undefined, keyPq: async () => undefined, sandboxId: SANDBOX })(mint())).rejects.toBeInstanceOf(PlatformKeyUnknownError);
        // A daemon handed no way to the hybrid key cannot verify one.
        await expect(identityAssertionVerifier({ key: async () => pemPair().publicKey, sandboxId: SANDBOX })(mint())).rejects.toBeInstanceOf(PlatformKeyUnknownError);
    });

    it("is refused for another key", async () => {
        const other = hybridSigningKeyOf(newHybridSigningKey());
        await expect(identityAssertionVerifier({ key: async () => undefined, keyPq: async () => other.public, sandboxId: SANDBOX })(mint())).rejects.toThrow("not the platform's");
    });
});

describe("the hybrid owner ticket", () => {
    const { privateKey, publicKey } = pemPair();
    const ticket = (email = "ada@example.org") => mintOwnerTicketPq(hybrid, { sandboxId: SANDBOX, email, issuedAtMs: Date.now() });
    const classical = () => mintOwnerTicket(privateKey, { sandboxId: SANDBOX, email: "ada@example.org", issuedAtMs: Date.now() });

    it("verifies ot2 against the hybrid key, and ot1 until the pin, then never", () => {
        let pinned = false;
        const verify = ownerTicketVerifier(publicKey, SANDBOX, { key: hybrid.public, refusesClassical: () => pinned });
        expect([verify(ticket()), verify(classical())]).toEqual([{ email: "ada@example.org" }, { email: "ada@example.org" }]);
        pinned = true;
        expect([verify(ticket()), verify(classical())]).toEqual([{ email: "ada@example.org" }, undefined]);
    });

    it("is refused by a daemon handed no hybrid key, which keeps taking ot1", () => {
        const verify = ownerTicketVerifier(publicKey, SANDBOX);
        expect([verify(ticket()), verify(classical())]).toEqual([undefined, { email: "ada@example.org" }]);
    });
});

describe("the platform's proofs as the config allows them", () => {
    const token = "tok";
    const config = (publicKeyPq: string) => ({ connectToken: token, platform: { url: "https://platform.test", publicKey: pemPair().publicKey, identityKey: "", publicKeyPq, identityKeyPq: "" } });

    it("hands the ticket its hybrid key from the env, and pins both proofs on the announce", async () => {
        const keys = { identity: createPlatformIdentityKey(""), hybrid: createPlatformHybridKey("") };
        const proofs = platformProofsOf(config(hybridPublicKeyText(hybrid.public)), keys);
        const id = sandboxIdFromToken(token) ?? "";
        const ticket = mintOwnerTicketPq(hybrid, { sandboxId: id, email: "ada@example.org", issuedAtMs: Date.now() });
        expect(proofs.ownerTicket?.(ticket)).toEqual({ email: "ada@example.org" });
        keys.hybrid.learn(hybridPublicKeyText(hybrid.public));
        await expect(proofs.identityAssertion?.(mintIdentityAssertionPq(hybrid, { sandboxId: id, email: "ada@example.org", method: "email", issuedAtMs: Date.now() }))).resolves.toEqual({
            email: "ada@example.org",
        });
        expect(platformProofsOf({ ...config(""), platform: { ...config("").platform, publicKey: "" } }, keys)).not.toHaveProperty("ownerTicket");
    });
});
