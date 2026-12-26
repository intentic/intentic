import { readFileSync } from "node:fs";
import { join } from "node:path";
import { packageRoot } from "@intentic/constants/node";
import type { KeyringGrant, SealedBox } from "../schemas/keyring.js";
import { KeyringPhoneFillSchema, KeyringSandboxKeysSchema, SealedBoxSchema, SignedKeyringGrantSchema, SignedKeyringPhoneFillSchema } from "../schemas/keyring.js";
import {
    classicalAccepted,
    grantNonce,
    isHybridBox,
    keyFingerprint,
    newSealKeyPair,
    newSignKeyPair,
    pairingFingerprints,
    phoneFingerprint,
    pqKeyFits,
    pqPinVerdict,
    pqPublicKey,
    recipientOf,
    seal,
    SealDowngradeError,
    sealHybridWith,
    sealWithEphemeral,
    type KeyringKeyPair,
    signGrant,
    signPqKeyFits,
    signPqPinVerdict,
    signPqPublicKey,
    signPqWith,
    sigPqHolds,
    unseal,
    verifyGrant,
    withPq,
    withSignPq,
    witnessed,
    type SealPurpose,
} from "./keyring-seal.js";

const goldenPath = join(packageRoot(import.meta.url), "golden", "keyring-seal.json");
const golden = JSON.parse(readFileSync(goldenPath, "utf8")) as {
    recipient: { publicKey: string; privateKey: string };
    phone: { publicKey: string; privateKey: string };
    vectors: Array<{
        name: string;
        plaintext: string;
        purpose: SealPurpose;
        ephemeral: { publicKey: string; privateKey: string };
        iv: string;
        box: SealedBox;
    }>;
    unseal: { phonePlaintext: string; phonePurpose: SealPurpose };
    hybrid: {
        recipient: KeyringKeyPair & { pqPublic: string; fingerprint: string };
        phone: KeyringKeyPair & { pqPublic: string; fingerprint: string };
        phoneFingerprint: { presence: string; classical: string; hybrid: string };
        vectors: Array<{ name: string; plaintext: string; purpose: SealPurpose; random: { ephemeral: string; mlkem: string; nonce: string }; box: SealedBox }>;
    };
};

const SANDBOX = "https://a1b2c3d4e5f6.intentic.dev";

const grantAt = (now: number, over: Partial<KeyringGrant> = {}): KeyringGrant => ({
    v: 1,
    sandbox: SANDBOX,
    secret: "VPN_FORTI",
    target: { kind: "window", programs: ["FortiClient.exe"], anyField: false },
    purpose: "agent",
    detail: "FortiClient sign-in",
    nonce: grantNonce(),
    issuedAt: now,
    expiresAt: now + 60_000,
    ...over,
});

describe("sealed boxes", () => {
    const purpose = { kind: "release", sandbox: SANDBOX, secret: "VPN_FORTI", nonce: "abcdefghijklmnopqrstuv" } as const;

    // Classical to a bare key, as every keyring sealed before post-quantum keys, and hybrid to one that showed a key.
    test.each<[string, (pair: KeyringKeyPair) => Parameters<typeof seal>[0]]>([
        ["classical", (pair) => ({ key: pair.publicKey })],
        ["hybrid", recipientOf],
    ])("a %s box opens for its own key and purpose alone, and is fresh every time", (kind, recipient) => {
        const pair = newSealKeyPair();
        const box = seal(recipient(pair), "hunter2-but-longer", purpose);
        expect(isHybridBox(box)).toBe(kind === "hybrid");
        expect(unseal(pair, box, purpose)).toBe("hunter2-but-longer");
        expect(() => unseal(newSealKeyPair(), box, purpose)).toThrow();
        // One release cannot stand in for another.
        expect(() => unseal(pair, box, { ...purpose, secret: "OTHER" })).toThrow();
        expect(() => unseal(pair, box, { ...purpose, kind: "type" })).toThrow();
        expect(() => unseal(pair, { ...box, tag: `${box.tag.startsWith("A") ? "B" : "A"}${box.tag.slice(1)}` }, purpose)).toThrow();
        // Equal values do not look equal.
        expect(seal(recipient(pair), "hunter2-but-longer", purpose).data).not.toBe(box.data);
    });
});

describe("post-quantum boxes (hkem/1)", () => {
    const purpose = { kind: "release", sandbox: SANDBOX, secret: "VPN_FORTI", nonce: "abcdefghijklmnopqrstuv" } as const;

    test("the ML-KEM half alone holds the box shut", () => {
        const pair = newSealKeyPair();
        const box = seal(recipientOf(pair), "value", purpose);
        // Same X25519 key, another ML-KEM seed.
        expect(() => unseal({ ...pair, pq: newSealKeyPair().pq }, box, purpose)).toThrow();
        const kem = box.kem ?? "";
        expect(() => unseal(pair, { ...box, kem: `${kem.startsWith("A") ? "B" : "A"}${kem.slice(1)}` }, purpose)).toThrow();
    });

    test("refuse a hybrid box to a pair that has no post-quantum half, and one missing its kem or suite", () => {
        const pair = newSealKeyPair();
        const box = seal(recipientOf(pair), "value", purpose);
        expect(() => unseal({ publicKey: pair.publicKey, privateKey: pair.privateKey }, box, purpose)).toThrow(/no post-quantum half/u);
        const { kem: _kem, ...noKem } = box;
        expect(() => unseal(pair, noKem, purpose)).toThrow();
        const { suite: _suite, ...noSuite } = box;
        expect(() => unseal(pair, noSuite, purpose)).toThrow();
    });

    test("never seals to a post-quantum key that does not belong with its X25519 key", () => {
        const pair = newSealKeyPair();
        const other = recipientOf(newSealKeyPair());
        expect(pqKeyFits(pair.publicKey, other.pq ?? "")).toBe(false);
        expect(() => seal({ key: pair.publicKey, pq: other.pq }, "value", purpose)).toThrow();
    });

    test("a pair minted before post-quantum keys keeps its X25519 key when completed", () => {
        const minted = newSealKeyPair();
        const before = { publicKey: minted.publicKey, privateKey: minted.privateKey };
        const after = withPq(before);
        expect(after.publicKey).toBe(before.publicKey);
        expect(pqKeyFits(after.publicKey, pqPublicKey(after) ?? "")).toBe(true);
        expect(withPq(after)).toBe(after);
        expect(pqPublicKey(before)).toBeUndefined();
    });

    test("the largest value an entry holds still fits one hybrid box", () => {
        const pair = newSealKeyPair();
        const box = seal(recipientOf(pair), "x".repeat(32 * 1024), purpose);
        expect(SealedBoxSchema.safeParse(box).success).toBe(true);
    });
});

describe("the no-downgrade rule", () => {
    test("a classical box is refused only once the peer has sealed hybrid, and never one at rest", () => {
        const pair = newSealKeyPair();
        const purpose = { kind: "inbox", sandbox: SANDBOX, secret: "X" } as const;
        const classical = seal({ key: pair.publicKey }, "value", purpose);
        const hybrid = seal(recipientOf(pair), "value", purpose);
        const peer = {};
        expect(classicalAccepted(peer)).toBe(true);
        expect(witnessed(peer, classical, 1)).toBe(peer);
        const seen = witnessed(peer, hybrid, 5);
        expect(seen).toEqual({ hybridSince: 5 });
        expect(witnessed(seen, hybrid, 9)).toBe(seen);
        expect(classicalAccepted(seen)).toBe(false);
        expect(classicalAccepted(seen, true)).toBe(true);
        expect(() => unseal(pair, classical, purpose, { hybridOnly: !classicalAccepted(seen) })).toThrow(SealDowngradeError);
        expect(unseal(pair, hybrid, purpose, { hybridOnly: true })).toBe("value");
        expect(unseal(pair, classical, purpose, { hybridOnly: !classicalAccepted(seen, true) })).toBe("value");
    });

    test("pins take a post-quantum key appearing, refuse one that changed, and keep one that went missing", () => {
        const pair = newSealKeyPair();
        const pq = pqPublicKey(pair) ?? "";
        const otherPq = pqPublicKey({ ...pair, pq: newSealKeyPair().pq }) ?? "";
        expect(pqPinVerdict(pair.publicKey, undefined, pq)).toEqual({ kind: "upgrade", pq });
        expect(pqPinVerdict(pair.publicKey, pq, pq)).toEqual({ kind: "same" });
        expect(pqPinVerdict(pair.publicKey, pq, undefined)).toEqual({ kind: "same" });
        expect(pqPinVerdict(pair.publicKey, pq, otherPq)).toEqual({ kind: "mismatch" });
        // An offer whose X25519 half is another key is no offer.
        expect(pqPinVerdict(newSealKeyPair().publicKey, undefined, pq)).toEqual({ kind: "same" });
    });
});

describe("grants", () => {
    const pair = newSignKeyPair();
    const now = 1_800_000_000_000;
    const signed = signGrant(pair, grantAt(now));
    // SAFETY: the payload is the grant signGrant just serialised, so it parses back to one.
    const body = JSON.parse(Buffer.from(signed.payload, "base64url").toString("utf8")) as KeyringGrant;
    const changed = Buffer.from(JSON.stringify({ ...body, secret: "BANK" }), "utf8").toString("base64url");

    test("hold under the signing key while they last", () => {
        expect(verifyGrant(pair.publicKey, signed, now + 1000)).toMatchObject({ ok: true, grant: { secret: "VPN_FORTI" } });
    });

    test.each([
        ["another sandbox's key", newSignKeyPair().publicKey, signed, now, "bad-grant"],
        ["a payload changed after signing", pair.publicKey, { ...signed, payload: changed }, now, "bad-grant"],
        ["one that ran out", pair.publicKey, signed, now + 61_000, "expired"],
        ["one from far in the future", pair.publicKey, signGrant(pair, grantAt(now + 10 * 60_000)), now, "bad-grant"],
    ])("refuse %s", (_name, key, grant, at, code) => {
        expect(verifyGrant(key, grant, at)).toMatchObject({ ok: false, code });
    });

    test("are never signed for longer than two minutes", () => {
        expect(() => signGrant(pair, grantAt(now, { expiresAt: now + 5 * 60_000 }))).toThrow();
    });
});

describe("post-quantum grants (hsig/1)", () => {
    const pair = newSignKeyPair();
    const signPq = signPqPublicKey(pair) ?? "";
    const now = Date.now();

    test("a signing pair's hsig/1 key starts with its Ed25519 key, so the two are seen to belong together", () => {
        expect(KeyringSandboxKeysSchema.parse({ sign: pair.publicKey, seal: newSealKeyPair().publicKey, signPq }).signPq).toBe(signPq);
        expect(Buffer.from(signPq, "base64url").subarray(0, 32).toString("base64url")).toBe(pair.publicKey);
        expect(signPqKeyFits(pair.publicKey, signPq)).toBe(true);
        expect(signPqKeyFits(newSignKeyPair().publicKey, signPq)).toBe(false);
        expect(signPqKeyFits(pair.publicKey, signPq.slice(1))).toBe(false);
    });

    test("a pair minted before post-quantum keys keeps its Ed25519 key when completed, and its seed must hold that key", () => {
        const { pq: _pq, ...classical } = newSignKeyPair();
        const completed = withSignPq(classical);
        expect(completed.publicKey).toBe(classical.publicKey);
        expect(withSignPq(completed)).toBe(completed);
        expect(signPqPublicKey(classical)).toBeUndefined();
        expect(signPqKeyFits(classical.publicKey, signPqPublicKey(completed) ?? "")).toBe(true);
        expect(() => signPqPublicKey({ ...completed, pq: newSignKeyPair().pq })).toThrow(/does not hold its own Ed25519 key/);
    });

    test("carry both signatures only where asked, and verify with the hsig/1 key pinned or without", () => {
        const grant = grantAt(now);
        const classical = signGrant(pair, grant);
        const hybrid = signGrant(pair, grant, true);
        expect(classical).not.toHaveProperty("sigPq");
        expect(SignedKeyringGrantSchema.parse(hybrid).sigPq).toHaveLength(6255);
        expect(hybrid.payload).toBe(classical.payload);
        expect(verifyGrant(pair.publicKey, hybrid, now, signPq)).toMatchObject({ ok: true });
        // A keyring that has not pinned the sandbox's hsig/1 key reads both as it always read grants.
        expect(verifyGrant(pair.publicKey, hybrid, now)).toMatchObject({ ok: true });
        expect(verifyGrant(pair.publicKey, classical, now)).toMatchObject({ ok: true });
        // A pair without its post-quantum half signs classical even when asked.
        const { pq: _pq, ...bare } = pair;
        expect(signGrant(bare, grantAt(now), true)).not.toHaveProperty("sigPq");
    });

    test("once the hsig/1 key is pinned, a grant without its signature is refused (no downgrade)", () => {
        expect(verifyGrant(pair.publicKey, signGrant(pair, grantAt(now)), now, signPq)).toEqual({
            ok: false,
            code: "bad-grant",
            reason: "the grant carries no post-quantum signature, though this keyring holds the sandbox's post-quantum key",
        });
    });

    test("refuse a changed signature, a changed payload, and another sandbox's hsig/1 key", () => {
        const hybrid = signGrant(pair, grantAt(now), true);
        const sigPq = Buffer.from(hybrid.sigPq ?? "", "base64url");
        for (const at of [0, 64, sigPq.length - 1]) {
            const changed = Buffer.from(sigPq);
            changed[at] = (changed[at] ?? 0) ^ 1;
            expect(verifyGrant(pair.publicKey, { ...hybrid, sigPq: changed.toString("base64url") }, now, signPq)).toMatchObject({
                ok: false,
                reason: "the grant's post-quantum signature is not the sandbox's",
            });
        }
        // The payload changed and both signatures carried over: the Ed25519 one fails first, as it always did.
        // SAFETY: the payload is the grant signGrant just serialised, so it parses back to one.
        const body = JSON.parse(Buffer.from(hybrid.payload, "base64url").toString("utf8")) as KeyringGrant;
        const payload = Buffer.from(JSON.stringify({ ...body, secret: "BANK" }), "utf8").toString("base64url");
        expect(verifyGrant(pair.publicKey, { ...hybrid, payload }, now, signPq)).toMatchObject({ ok: false, reason: "the grant's signature is not the sandbox's" });
        // Signed by this sandbox's Ed25519 key, but checked against another hsig/1 key pinned for it.
        const other = withSignPq({ publicKey: pair.publicKey, privateKey: pair.privateKey });
        expect(verifyGrant(pair.publicKey, hybrid, now, signPqPublicKey(other))).toMatchObject({ ok: false, reason: "the grant's post-quantum signature is not the sandbox's" });
    });

    test("an hsig/1 signature is bound to its domain: an administrator grant's never stands for a keyring grant's", () => {
        const hybrid = signGrant(pair, grantAt(now), true);
        const payload = Buffer.from(hybrid.payload, "base64url");
        const asAdmin = signPqWith(pair, "admin-run-grant", payload) ?? "";
        expect(sigPqHolds(signPq, "admin-run-grant", payload, asAdmin)).toBe(true);
        expect(verifyGrant(pair.publicKey, { ...hybrid, sigPq: asAdmin }, now, signPq)).toMatchObject({ ok: false, reason: "the grant's post-quantum signature is not the sandbox's" });
        expect(sigPqHolds(signPq, "admin-run-grant", payload, hybrid.sigPq ?? "")).toBe(false);
    });

    test("pins take an hsig/1 key appearing beside the pinned key, refuse one that changed, and keep one that went missing", () => {
        const other = signPqPublicKey(withSignPq({ publicKey: pair.publicKey, privateKey: pair.privateKey })) ?? "";
        expect(signPqPinVerdict(pair.publicKey, undefined, signPq)).toEqual({ kind: "upgrade", pq: signPq });
        expect(signPqPinVerdict(pair.publicKey, signPq, signPq)).toEqual({ kind: "same" });
        expect(signPqPinVerdict(pair.publicKey, signPq, undefined)).toEqual({ kind: "same" });
        expect(signPqPinVerdict(pair.publicKey, signPq, other)).toEqual({ kind: "mismatch" });
        // One whose Ed25519 half is another key is no offer.
        expect(signPqPinVerdict(newSignKeyPair().publicKey, undefined, signPq)).toEqual({ kind: "same" });
    });

    test("the largest grant still fits the payload cap, with both signatures in a strict object", () => {
        const longest = grantAt(now, { detail: "d".repeat(300), conversation: "c".repeat(200), secret: `S${"X".repeat(127)}` });
        const hybrid = signGrant(pair, longest, true);
        expect(SignedKeyringGrantSchema.safeParse(hybrid).success).toBe(true);
        expect(SignedKeyringGrantSchema.safeParse({ ...hybrid, extra: 1 }).success).toBe(false);
    });
});

test("fingerprints read in groups of four, the whole SHA-256 once a post-quantum key is in them", () => {
    const pair = newSealKeyPair();
    expect(keyFingerprint(pair.publicKey)).toMatch(/^[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/u);
    const full = keyFingerprint(pair.publicKey, pqPublicKey(pair));
    expect(full).toMatch(/^(?:[0-9A-F]{4}-){15}[0-9A-F]{4}$/u);
    expect(full).not.toBe(keyFingerprint(pair.publicKey, pqPublicKey({ ...pair, pq: newSealKeyPair().pq })));
});

test("a pairing shows both post-quantum fingerprints only when both sides have a post-quantum key", () => {
    const self = recipientOf(newSealKeyPair());
    const peer = recipientOf(newSealKeyPair());
    expect(pairingFingerprints(self, peer)).toEqual({ self: keyFingerprint(self.key, self.pq), peer: keyFingerprint(peer.key, peer.pq) });
    // An older peer shows the classical pair; so does this side, so the screens agree.
    expect(pairingFingerprints(self, { key: peer.key })).toEqual({ self: keyFingerprint(self.key), peer: keyFingerprint(peer.key) });
});

test("a phone's fill request with its post-quantum key still fits the payload cap, at the longest of every field", () => {
    const pq = recipientOf(newSealKeyPair()).pq ?? "";
    const fill = KeyringPhoneFillSchema.parse({
        v: 1,
        device: "d".repeat(128),
        origin: { kind: "site", host: "h".repeat(253) },
        username: "u".repeat(256),
        nonce: grantNonce(),
        issuedAt: 1_800_000_000_000,
        expiresAt: 1_800_000_120_000,
        sealPq: pq,
    });
    const payload = Buffer.from(JSON.stringify(fill), "utf8").toString("base64url");
    expect(SignedKeyringPhoneFillSchema.safeParse({ payload, sig: "c2ln" }).success).toBe(true);
});

describe("golden vectors (shared with the Android app)", () => {
    test.each(golden.vectors)("$name seals to the golden box", ({ name, plaintext, purpose, ephemeral, iv, box }) => {
        const recipient = name === "phone" ? golden.phone.publicKey : golden.recipient.publicKey;
        const rebuilt = sealWithEphemeral(recipient, plaintext, purpose, ephemeral, Buffer.from(iv, "base64url"));
        expect(rebuilt).toEqual(SealedBoxSchema.parse(box));
    });

    test("the phone opens the golden phone box", () => {
        const phoneVector = golden.vectors.find((vector) => vector.name === "phone");
        if (phoneVector === undefined) {
            throw new Error("the golden file has no phone vector");
        }
        expect(unseal(golden.phone, phoneVector.box, phoneVector.purpose)).toBe(golden.unseal.phonePlaintext);
    });

    test("the hybrid pairs are the classical golden pairs, completed", () => {
        for (const [pair, classical] of [
            [golden.hybrid.recipient, golden.recipient],
            [golden.hybrid.phone, golden.phone],
        ] as const) {
            expect(pair.publicKey).toBe(classical.publicKey);
            expect(pqPublicKey(pair)).toBe(pair.pqPublic);
            expect(keyFingerprint(pair.publicKey, pair.pqPublic)).toBe(pair.fingerprint);
        }
    });

    test("a phone's fingerprint is the presence key's alone before post-quantum keys, and over all three after", () => {
        const { presence, classical, hybrid } = golden.hybrid.phoneFingerprint;
        expect(phoneFingerprint(presence, golden.hybrid.phone.publicKey)).toBe(classical);
        expect(phoneFingerprint(presence, golden.hybrid.phone.publicKey, golden.hybrid.phone.pqPublic)).toBe(hybrid);
        expect(hybrid).toMatch(/^(?:[0-9A-F]{4}-){15}[0-9A-F]{4}$/u);
    });

    test.each(golden.hybrid.vectors)("$name seals hybrid to the golden box", ({ name, plaintext, purpose, random, box }) => {
        const to = name === "phone" ? golden.hybrid.phone : golden.hybrid.recipient;
        const queue = [random.ephemeral, random.mlkem, random.nonce].map((part) => Buffer.from(part, "base64url"));
        const rebuilt = sealHybridWith({ key: to.publicKey, pq: to.pqPublic }, plaintext, purpose, (length) => {
            const next = queue.shift();
            if (next?.length !== length) {
                throw new Error(`asked for ${String(length)} bytes`);
            }
            return next;
        });
        expect(rebuilt).toEqual(SealedBoxSchema.parse(box));
        expect(unseal(to, box, purpose)).toBe(plaintext);
    });
});
