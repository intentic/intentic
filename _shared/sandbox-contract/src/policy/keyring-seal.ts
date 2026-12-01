import { createCipheriv, createDecipheriv, createHash, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes, sign, verify, type KeyObject } from "node:crypto";
import { z } from "zod";
import { AEAD_TAG_BYTES, ED25519_SEED_BYTES, HKEM_SUITE, HSIG_SUITE, MLDSA87_SEED_BYTES, MLKEM1024_SEED_BYTES, X25519_BYTES } from "../protocol/crypto/suites.js";
import { type HkemKeyPair, hkemKeyPairFromSeed, hkemOpen, hkemPublicFromBytes, hkemPublicToBytes, hkemSeal, type RandomSource } from "../protocol/crypto/hkem.js";
import { type HsigKeyPair, hsigKeyPairFromSeed, hsigPublicFromBytes, hsigPublicToBytes, hsigSigFromBytes, hsigSign, hsigSigToBytes, hsigVerify } from "../protocol/crypto/hsig.js";
import {
    KEYRING_GRANT_TTL_MAX_MS,
    KEYRING_KEY_RE,
    KEYRING_PQ_KEY_RE,
    KEYRING_PQ_SEED_RE,
    KEYRING_SIGN_PQ_KEY_RE,
    KeyringGrantSchema,
    type KeyringGrant,
    type SealedBox,
    SealedBoxSchema,
    type SignedKeyringGrant,
} from "../schemas/keyring.js";

// The two primitives a device-held secret rides on (schemas/keyring.ts): a SEALED BOX, a value only the holder of one
// key can open, and a GRANT, the sandbox's signed word for one use of one value. Shared by the daemon, which
// signs grants and opens what is sealed to it, the keyring, which verifies grants and seals, and the machine agent; one
// file so they cannot drift on an encoding.
//
// A box comes in two suites (2026-12-01, docs/architecture/cryptography.md). The classical one (v1) is X25519 alone,
// for a receiver that never showed a post-quantum key. The post-quantum one is hkem/1 (protocol/crypto/hkem.ts): the
// receiver's X25519 key and an ML-KEM-1024 key beside it, both secrets in one key, so a box recorded today stays shut
// for a quantum computer later. It fills the same fields (`epk` is hkem/1's ephemeral X25519 key, `iv` its nonce, `tag`
// and `data` its ciphertext split) and adds `suite` and `kem`, the ML-KEM ciphertext. The receiver's key pair is the
// X25519 pair it already had plus a 64-byte ML-KEM seed (`pq`); its hkem/1 public key is published beside the old one
// (`sealPq` beside `seal`), and a sender seals hybrid exactly when it holds that key.
//
// A grant is signed the same two ways (2026-12-01): Ed25519 alone in `sig`, which every keyring checks, and hsig/1
// (protocol/crypto/hsig.ts, Ed25519 and ML-DSA-87) in `sigPq`, for a keyring that said it checks one. The signing pair
// is the Ed25519 pair it already had plus its whole hsig/1 seed (`pq`), whose Ed25519 half is that same key, so its
// hsig/1 public key (`signPq`, published beside `sign`) starts with `sign` and a verifier can tell the two belong together.

const SEAL_INFO = Buffer.from("intentic-keyring/seal/v1", "utf8");
const SEAL_INFO_HYBRID = "intentic-keyring/seal/v2";
const GRANT_DOMAIN = Buffer.from("intentic-keyring/grant/v1\0", "utf8");
// The hsig/1 domain of a grant's `sigPq`, over the same payload bytes as `sig`.
const GRANT_PQ_DOMAIN = "keyring-grant";
// A clock on either side may run a little ahead; a grant from much further in the future is not one this sandbox made.
const GRANT_SKEW_MS = 30_000;

// A key pair as it is stored: both halves raw, base64url, the `x` and `d` of their JWK. A sealing pair may carry `pq`,
// ML-KEM-1024's 64-byte seed (d ‖ z), base64url: with the X25519 private key it is the whole hkem/1 seed. A signing pair
// may carry `pq` too, its whole 64-byte hsig/1 seed: Ed25519's 32 bytes, the same as `privateKey`, then ML-DSA-87's.
// Kept whole rather than ML-DSA's half alone so the field has a sealing pair's pattern, which a daemon from before reads
// without refusing the file. Absent from a pair minted before 2026-12-01, which `withPq` or `withSignPq` completes.
export interface KeyringKeyPair {
    readonly publicKey: string;
    readonly privateKey: string;
    readonly pq?: string | undefined;
}

type Curve = "X25519" | "Ed25519";

// The halves of an OKP key's JWK, which Node always writes for a private key it just made.
const OkpJwkSchema = z.object({ x: z.string().regex(KEYRING_KEY_RE), d: z.string().regex(KEYRING_KEY_RE) });

const pairOf = (curve: Curve): KeyringKeyPair => {
    // allow(crypto-primitives): the classical halves of the keyring's pairs: X25519 is hkem/1's beside the `pq` seed and the v1 box's alone, Ed25519 is hsig/1's and the key every pin names
    const { privateKey } = curve === "X25519" ? generateKeyPairSync("x25519") : generateKeyPairSync("ed25519");
    const jwk = OkpJwkSchema.parse(privateKey.export({ format: "jwk" }));
    return { publicKey: jwk.x, privateKey: jwk.d };
};

const newPqSeed = (): string => randomBytes(MLKEM1024_SEED_BYTES).toString("base64url");

// A sealing pair with its post-quantum half.
export const newSealKeyPair = (): KeyringKeyPair => ({ ...pairOf("X25519"), pq: newPqSeed() });

// A signing pair as it is from now on: one minted before post-quantum keys gains its hsig/1 seed around the Ed25519 key it
// has (every pin of that key stays good). Callers store the result where the pair lives, so the seed is minted once.
export const withSignPq = (pair: KeyringKeyPair): KeyringKeyPair =>
    pair.pq === undefined ? { ...pair, pq: Buffer.concat([Buffer.from(pair.privateKey, "base64url"), randomBytes(MLDSA87_SEED_BYTES)]).toString("base64url") } : pair;

// A signing pair with its post-quantum half.
export const newSignKeyPair = (): KeyringKeyPair => withSignPq(pairOf("Ed25519"));

// The pair as it is from now on: one minted before post-quantum keys gains its ML-KEM seed, keeping its X25519 key (every
// pin of it stays good). Callers store the result where the pair lives, so the seed is minted once.
export const withPq = (pair: KeyringKeyPair): KeyringKeyPair => (pair.pq === undefined ? { ...pair, pq: newPqSeed() } : pair);

// The hkem/1 key pair a stored pair stands for, expanded once per process (ML-KEM's key generation is the slow part).
const expanded = new Map<string, HkemKeyPair>();
const EXPANDED_MAX = 32;
const hkemPairOf = (pair: KeyringKeyPair): HkemKeyPair | undefined => {
    if (pair.pq === undefined) {
        return undefined;
    }
    if (!KEYRING_PQ_SEED_RE.test(pair.pq) || !KEYRING_KEY_RE.test(pair.privateKey)) {
        throw new Error("a keyring key pair's post-quantum seed is malformed");
    }
    const id = `${pair.privateKey}.${pair.pq}`;
    const known = expanded.get(id);
    if (known !== undefined) {
        return known;
    }
    const keys = hkemKeyPairFromSeed(Buffer.concat([Buffer.from(pair.privateKey, "base64url"), Buffer.from(pair.pq, "base64url")]));
    if (Buffer.from(keys.public.x25519).toString("base64url") !== pair.publicKey) {
        throw new Error("a keyring key pair's halves do not belong together");
    }
    if (expanded.size >= EXPANDED_MAX) {
        expanded.clear();
    }
    expanded.set(id, keys);
    return keys;
};

// The pair's hkem/1 public key, what a `…Pq` field publishes; undefined while it has no post-quantum half.
export const pqPublicKey = (pair: KeyringKeyPair): string | undefined => {
    const keys = hkemPairOf(pair);
    return keys === undefined ? undefined : Buffer.from(hkemPublicToBytes(keys.public)).toString("base64url");
};

// Whether `pq` is an hkem/1 public key whose X25519 half is `key`: a published pair that belongs together. A `…Pq`
// field that does not is ignored, never sealed to.
export const pqKeyFits = (key: string, pq: string): boolean => {
    if (!KEYRING_KEY_RE.test(key) || !KEYRING_PQ_KEY_RE.test(pq)) {
        return false;
    }
    const parsed = hkemPublicFromBytes(Buffer.from(pq, "base64url"));
    return parsed !== undefined && Buffer.from(parsed.x25519).toString("base64url") === key;
};

// The hsig/1 key pair a stored signing pair stands for, expanded once per process like the hkem/1 one above.
const expandedSign = new Map<string, HsigKeyPair>();
const hsigPairOf = (pair: KeyringKeyPair): HsigKeyPair | undefined => {
    if (pair.pq === undefined) {
        return undefined;
    }
    if (!KEYRING_PQ_SEED_RE.test(pair.pq) || !KEYRING_KEY_RE.test(pair.privateKey)) {
        throw new Error("a keyring signing pair's post-quantum seed is malformed");
    }
    const known = expandedSign.get(pair.pq);
    if (known !== undefined && Buffer.from(known.public.ed25519).toString("base64url") === pair.publicKey) {
        return known;
    }
    const seed = Buffer.from(pair.pq, "base64url");
    if (!seed.subarray(0, ED25519_SEED_BYTES).equals(Buffer.from(pair.privateKey, "base64url"))) {
        throw new Error("a keyring signing pair's post-quantum seed does not hold its own Ed25519 key");
    }
    const keys = hsigKeyPairFromSeed(HSIG_SUITE, seed);
    if (Buffer.from(keys.public.ed25519).toString("base64url") !== pair.publicKey) {
        throw new Error("a keyring signing pair's halves do not belong together");
    }
    if (expandedSign.size >= EXPANDED_MAX) {
        expandedSign.clear();
    }
    expandedSign.set(pair.pq, keys);
    return keys;
};

// The signing pair's hsig/1 public key, what `signPq` publishes; undefined while it has no post-quantum half.
export const signPqPublicKey = (pair: KeyringKeyPair): string | undefined => {
    const keys = hsigPairOf(pair);
    return keys === undefined ? undefined : Buffer.from(hsigPublicToBytes(keys.public)).toString("base64url");
};

// The signing pair's hsig/1 signature over `message` under `domain`, base64url (what a `sigPq` carries); undefined while
// the pair has no post-quantum half. A keyring grant's and an administrator grant's (policy/admin/admin-grant.ts).
export const signPqWith = (pair: KeyringKeyPair, domain: string, message: Uint8Array): string | undefined => {
    const keys = hsigPairOf(pair);
    return keys === undefined ? undefined : Buffer.from(hsigSigToBytes(hsigSign(domain, message, keys))).toString("base64url");
};

// Whether `sigPq` is the hsig/1 signature of the holder of `signPq` over `message` under `domain`; false for anything
// malformed.
export const sigPqHolds = (signPq: string, domain: string, message: Uint8Array, sigPq: string): boolean => {
    const key = hsigPublicFromBytes(HSIG_SUITE, Buffer.from(signPq, "base64url"));
    const sig = hsigSigFromBytes(HSIG_SUITE, Buffer.from(sigPq, "base64url"));
    return key !== undefined && sig !== undefined && hsigVerify(HSIG_SUITE, domain, message, sig, key);
};

// Whether `signPq` is an hsig/1 public key whose Ed25519 half is `sign`: a published pair that belongs together. One
// that does not is never pinned.
export const signPqKeyFits = (signKey: string, signPq: string): boolean => {
    if (!KEYRING_KEY_RE.test(signKey) || !KEYRING_SIGN_PQ_KEY_RE.test(signPq)) {
        return false;
    }
    const parsed = hsigPublicFromBytes(HSIG_SUITE, Buffer.from(signPq, "base64url"));
    return parsed !== undefined && Buffer.from(parsed.ed25519).toString("base64url") === signKey;
};

// Who a box is sealed to: an X25519 key, and its hkem/1 public key when the receiver showed one.
export interface SealRecipient {
    readonly key: string;
    readonly pq?: string | undefined;
}

// A recipient a hybrid box can be sealed to.
export interface HybridRecipient {
    readonly key: string;
    readonly pq: string;
}

// A pair's own public side, as a sender holding it would seal to it.
export const recipientOf = (pair: KeyringKeyPair): SealRecipient => ({ key: pair.publicKey, pq: pqPublicKey(pair) });

const publicKeyOf = (curve: Curve, x: string): KeyObject => createPublicKey({ key: { kty: "OKP", crv: curve, x }, format: "jwk" });
const privateKeyOf = (curve: Curve, pair: KeyringKeyPair): KeyObject =>
    createPrivateKey({ key: { kty: "OKP", crv: curve, x: pair.publicKey, d: pair.privateKey }, format: "jwk" });

// What a box is sealed FOR, mixed into its authentication tag: a box opened under any other purpose fails, so a value
// released for one grant cannot be presented as another's, nor a typing payload as an inbox item.
export type SealPurpose =
    | { readonly kind: "release"; readonly sandbox: string; readonly secret: string; readonly nonce: string }
    | { readonly kind: "type"; readonly sandbox: string; readonly secret: string; readonly nonce: string }
    | { readonly kind: "inbox"; readonly sandbox: string; readonly secret: string }
    | { readonly kind: "copy"; readonly sandbox: string; readonly secret: string; readonly updatedAt: number }
    | { readonly kind: "sync"; readonly account: string; readonly device: string; readonly revision: number }
    // A credential seen in use and sent to be kept (schemas/keyring.ts KeyringCaptureItem): bound to who saw it and when,
    // so a box lifted from one capture cannot be replayed as another's.
    | { readonly kind: "capture"; readonly via: string; readonly at: number }
    // A value released to a paired phone for one autofill (KeyringPhoneFill), bound to that request's nonce.
    | { readonly kind: "phone"; readonly device: string; readonly nonce: string };

export const sealAad = (purpose: SealPurpose): Buffer => {
    switch (purpose.kind) {
        case "release":
        case "type":
            return Buffer.from(`${purpose.kind}\0${purpose.sandbox}\0${purpose.secret}\0${purpose.nonce}`, "utf8");
        case "inbox":
            return Buffer.from(`inbox\0${purpose.sandbox}\0${purpose.secret}`, "utf8");
        case "copy":
            return Buffer.from(`copy\0${purpose.sandbox}\0${purpose.secret}\0${String(purpose.updatedAt)}`, "utf8");
        case "sync":
            return Buffer.from(`sync\0${purpose.account}\0${purpose.device}\0${String(purpose.revision)}`, "utf8");
        case "capture":
            return Buffer.from(`capture\0${purpose.via}\0${String(purpose.at)}`, "utf8");
        case "phone":
            return Buffer.from(`phone\0${purpose.device}\0${purpose.nonce}`, "utf8");
    }
};

const boxKey = (shared: Buffer, epk: string, recipient: string): Buffer =>
    Buffer.from(hkdfSync("sha256", shared, Buffer.concat([Buffer.from(epk, "base64url"), Buffer.from(recipient, "base64url")]), SEAL_INFO, 32));

// Seals `plaintext` to the holder of `recipient`'s private half, for `purpose` alone, with a caller-chosen ephemeral
// key and IV. The phone app's unit tests and golden/keyring-seal.json call this with fixed inputs so Kotlin can match.
export const sealWithEphemeral = (
    recipient: string,
    plaintext: string,
    purpose: SealPurpose,
    ephemeralPair: KeyringKeyPair,
    iv: Buffer,
): SealedBox => {
    // allow(crypto-primitives): the v1 box, sealed only to a receiver that has shown no hkem/1 key (rule 5)
    const shared = diffieHellman({ privateKey: privateKeyOf("X25519", ephemeralPair), publicKey: publicKeyOf("X25519", recipient) });
    const cipher = createCipheriv("aes-256-gcm", boxKey(shared, ephemeralPair.publicKey, recipient), iv);
    cipher.setAAD(sealAad(purpose));
    const data = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    return {
        v: 1,
        epk: ephemeralPair.publicKey,
        iv: iv.toString("base64url"),
        tag: cipher.getAuthTag().toString("base64url"),
        data: data.toString("base64url"),
    };
};

// Seals `plaintext` to `recipient` with hkem/1 under the given randomness (32 bytes of ephemeral X25519 secret, 32 of
// ML-KEM encapsulation randomness, 12 of nonce, in that order). The phone app's unit tests and golden/keyring-seal.json
// call this with scripted bytes so Kotlin can match.
export const sealHybridWith = (recipient: HybridRecipient, plaintext: string, purpose: SealPurpose, random: RandomSource): SealedBox => {
    if (!pqKeyFits(recipient.key, recipient.pq)) {
        throw new Error("the receiver's post-quantum key does not belong with its X25519 key");
    }
    const to = hkemPublicFromBytes(Buffer.from(recipient.pq, "base64url"));
    if (to === undefined) {
        throw new Error("the receiver's post-quantum key is malformed");
    }
    const sealed = hkemSeal(to, Buffer.from(plaintext, "utf8"), sealAad(purpose), SEAL_INFO_HYBRID, random);
    const ciphertext = Buffer.from(sealed.ciphertext);
    return {
        v: 1,
        epk: Buffer.from(sealed.enc.x25519).toString("base64url"),
        iv: Buffer.from(sealed.nonce).toString("base64url"),
        tag: ciphertext.subarray(ciphertext.length - AEAD_TAG_BYTES).toString("base64url"),
        data: ciphertext.subarray(0, ciphertext.length - AEAD_TAG_BYTES).toString("base64url"),
        suite: HKEM_SUITE,
        kem: Buffer.from(sealed.enc.mlkem1024).toString("base64url"),
    };
};

// Seals `plaintext` for `purpose` alone, to the holder of `recipient`'s private half: hybrid (hkem/1) whenever the
// recipient carries a post-quantum key, which is how rule (a) below is kept, classical (X25519) only to a bare key.
export const seal = (to: SealRecipient, plaintext: string, purpose: SealPurpose): SealedBox =>
    to.pq === undefined
        ? sealWithEphemeral(to.key, plaintext, purpose, pairOf("X25519"), randomBytes(12))
        : sealHybridWith({ key: to.key, pq: to.pq }, plaintext, purpose, (length) => randomBytes(length));

// Whether a box is the post-quantum suite. Judged on its fields alone, so a receiver can refuse a classical one before it
// holds the key that opens it (a locked vault).
export const isHybridBox = (box: SealedBox): boolean => box.suite !== undefined || box.kem !== undefined;

// A classical box from a peer that has sealed hybrid before, refused under rule (c) below.
export class SealDowngradeError extends Error {
    override name = "SealDowngradeError";
}

export interface UnsealOptions {
    // Refuse a classical box (rule c): `classicalAccepted` says when.
    readonly hybridOnly?: boolean | undefined;
}

const unsealHybrid = (pair: KeyringKeyPair, box: SealedBox, purpose: SealPurpose): string => {
    if (box.suite !== HKEM_SUITE || box.kem === undefined) {
        throw new Error("a post-quantum box names no suite this build opens, or lacks its ML-KEM ciphertext");
    }
    const keys = hkemPairOf(pair);
    if (keys === undefined) {
        throw new Error("a post-quantum box arrived for a key with no post-quantum half");
    }
    const epk = Buffer.from(box.epk, "base64url");
    if (epk.length !== X25519_BYTES) {
        throw new Error("a post-quantum box's ephemeral key is malformed");
    }
    const opened = hkemOpen(
        {
            enc: { x25519: epk, mlkem1024: Buffer.from(box.kem, "base64url") },
            nonce: Buffer.from(box.iv, "base64url"),
            ciphertext: Buffer.concat([Buffer.from(box.data, "base64url"), Buffer.from(box.tag, "base64url")]),
        },
        keys,
        sealAad(purpose),
        SEAL_INFO_HYBRID,
    );
    if (opened === undefined) {
        throw new Error("the box does not open for this key and purpose");
    }
    return Buffer.from(opened).toString("utf8");
};

// Opens a box sealed to `pair` for `purpose`, in whichever suite it names; throws on any way of not being one
// (malformed, another key, another purpose), and on a classical box when `hybridOnly` says the sender is past that.
export const unseal = (pair: KeyringKeyPair, box: SealedBox, purpose: SealPurpose, options: UnsealOptions = {}): string => {
    const parsed = SealedBoxSchema.parse(box);
    if (isHybridBox(parsed)) {
        return unsealHybrid(pair, parsed, purpose);
    }
    if (options.hybridOnly === true) {
        throw new SealDowngradeError("a classical box came from a sender that has sealed post-quantum boxes before, so it was refused");
    }
    // allow(crypto-primitives): opens a v1 box from a sender that has never sealed hybrid here; hybridOnly refuses one after (rule 5)
    const shared = diffieHellman({ privateKey: privateKeyOf("X25519", pair), publicKey: publicKeyOf("X25519", parsed.epk) });
    const decipher = createDecipheriv("aes-256-gcm", boxKey(shared, parsed.epk, pair.publicKey), Buffer.from(parsed.iv, "base64url"));
    decipher.setAAD(sealAad(purpose));
    decipher.setAuthTag(Buffer.from(parsed.tag, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(parsed.data, "base64url")), decipher.final()]).toString("utf8");
};

// A fresh grant's nonce: 16 random bytes, base64url.
export const grantNonce = (): string => randomBytes(16).toString("base64url");

// Signs `grant` with the sandbox's signing pair: Ed25519 in `sig` always, and hsig/1 in `sigPq` as well when `hybrid` says
// the keyring it goes to checks one (its state lists hsig/1 in `grantSigs`) and the pair has its post-quantum half.
export const signGrant = (pair: KeyringKeyPair, grant: KeyringGrant, hybrid = false): SignedKeyringGrant => {
    const body = KeyringGrantSchema.parse(grant);
    if (body.expiresAt - body.issuedAt > KEYRING_GRANT_TTL_MAX_MS || body.expiresAt <= body.issuedAt) {
        throw new Error(`a keyring grant lives at most ${String(KEYRING_GRANT_TTL_MAX_MS / 1000)} s`);
    }
    const payload = Buffer.from(JSON.stringify(body), "utf8");
    // allow(crypto-primitives): the Ed25519 sig every grant carries, which a keyring before hsig/1 grants verifies alone; sigPq rides beside it
    const sig = sign(null, Buffer.concat([GRANT_DOMAIN, payload]), privateKeyOf("Ed25519", pair));
    const signed = { payload: payload.toString("base64url"), sig: sig.toString("base64url") };
    const sigPq = hybrid ? signPqWith(pair, GRANT_PQ_DOMAIN, payload) : undefined;
    return sigPq === undefined ? signed : { ...signed, sigPq };
};

export type GrantVerdict =
    | { readonly ok: true; readonly grant: KeyringGrant }
    | { readonly ok: false; readonly code: "bad-grant" | "expired"; readonly reason: string };

// Verifies `signed` against the sandbox's pinned signing key at `nowMs`, and against its pinned hsig/1 key `signPq` when
// one is pinned (rule (d) below). The keyring checks the nonce, the share and the target against its own facts; this says
// only whether the sandbox said it, and said it recently.
export const verifyGrant = (signKey: string, signed: SignedKeyringGrant, nowMs: number, signPq?: string): GrantVerdict => {
    let payload: Buffer;
    try {
        payload = Buffer.from(signed.payload, "base64url");
        // allow(crypto-primitives): a pin from before hsig/1 grants takes the Ed25519 sig alone; a pinned signPq is held to next (rule (d))
        if (!verify(null, Buffer.concat([GRANT_DOMAIN, payload]), publicKeyOf("Ed25519", signKey), Buffer.from(signed.sig, "base64url"))) {
            return { ok: false, code: "bad-grant", reason: "the grant's signature is not the sandbox's" };
        }
    } catch {
        return { ok: false, code: "bad-grant", reason: "the grant could not be read" };
    }
    const pq = postQuantumVerdict(signPq, signed.sigPq, payload);
    if (pq !== undefined) {
        return pq;
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(payload.toString("utf8"));
    } catch {
        return { ok: false, code: "bad-grant", reason: "the grant is not JSON" };
    }
    const grant = KeyringGrantSchema.safeParse(parsed);
    if (!grant.success) {
        return { ok: false, code: "bad-grant", reason: "the grant is not one this keyring knows how to read" };
    }
    const { issuedAt, expiresAt } = grant.data;
    if (expiresAt - issuedAt > KEYRING_GRANT_TTL_MAX_MS || expiresAt <= issuedAt || issuedAt > nowMs + GRANT_SKEW_MS) {
        return { ok: false, code: "bad-grant", reason: "the grant's times are not ones this sandbox would sign" };
    }
    if (expiresAt <= nowMs) {
        return { ok: false, code: "expired", reason: "the grant has expired: the sandbox asks again" };
    }
    return { ok: true, grant: grant.data };
};

// ---- THE NO-DOWNGRADE RULE (docs/architecture/cryptography.md rule 5), decided here and nowhere else ----
//
// (a) A sender seals hybrid to every receiver whose post-quantum key it holds: `seal` does, given the pinned key.
// (b) A pinned post-quantum key is pinned like the X25519 key beside it: one appearing on a pin without one is taken
//     and kept (`pqPinVerdict` "upgrade"), one that changed is a mismatch, and one that went missing changes nothing, so
//     the sender keeps sealing hybrid and a path that cannot carry it fails rather than falls back.
// (c) A receiver refuses a classical box from a peer once that peer has sealed a hybrid one to it (`classicalAccepted`),
//     for what arrives from then on; a box that was already at rest still opens. The evidence is the peer's own hybrid
//     box rather than its key, so a peer that has a key but has not yet learned ours is not cut off in between.
//
// (d) Signatures keep the same rule from the other side. The sandbox signs a grant with hsig/1 as well (`sigPq`) for
//     every keyring that said it checks one; a keyring pins the sandbox's hsig/1 key like the Ed25519 key it starts with
//     (`signPqPinVerdict`, as (b): taken when it first appears beside the pinned key, a changed one a mismatch, a missing
//     one changing nothing), and once one is pinned, a grant whose `sigPq` is missing or does not verify under it is
//     refused (`verifyGrant`). A `sigPq` with nothing pinned to check it against is not read. remoted's Windows service
//     keeps the same rule for an administrator grant (`_devices/remoted/src/service/admin.rs`, `verify_grant`).
//
// Turning it off is this one switch: every receiver then takes a classical box, and a keyring a grant without `sigPq`,
// again; senders still seal and sign hybrid, and a `sigPq` that is there is still checked.
export const KEYRING_NO_DOWNGRADE = true;

// Rule (d) for one grant: undefined when it holds, the refusal when not.
const postQuantumVerdict = (signPq: string | undefined, sigPq: string | undefined, payload: Buffer): GrantVerdict | undefined => {
    if (signPq === undefined || (sigPq === undefined && !KEYRING_NO_DOWNGRADE)) {
        return undefined;
    }
    if (sigPq === undefined) {
        return { ok: false, code: "bad-grant", reason: "the grant carries no post-quantum signature, though this keyring holds the sandbox's post-quantum key" };
    }
    return sigPqHolds(signPq, GRANT_PQ_DOMAIN, payload, sigPq) ? undefined : { ok: false, code: "bad-grant", reason: "the grant's post-quantum signature is not the sandbox's" };
};

// What a receiver keeps of a peer for (c): when it first saw a hybrid box from it.
export interface HybridWitness {
    readonly hybridSince?: number | undefined;
}

// Whether a classical box from `peer` is taken: always for one already at rest, and for fresh traffic only from a peer
// never seen sealing hybrid.
export const classicalAccepted = (peer: HybridWitness | undefined, atRest = false): boolean => !KEYRING_NO_DOWNGRADE || atRest || peer?.hybridSince === undefined;

// The peer's record once `box` from it was taken: marked the first time it is hybrid, unchanged otherwise (same object,
// so a caller can tell nothing needs writing).
export const witnessed = <T extends HybridWitness>(peer: T, box: SealedBox, now: number): T =>
    peer.hybridSince === undefined && isHybridBox(box) ? { ...peer, hybridSince: now } : peer;

export type PqPinVerdict =
    | { readonly kind: "same" }
    // Kept from now on (b).
    | { readonly kind: "upgrade"; readonly pq: string }
    | { readonly kind: "mismatch" };

// A post-quantum key offered for `key` against the one pinned for it (b). An offer that does not belong with `key` is
// no offer: ignored where nothing is pinned, a mismatch where something is.
const pinVerdictOf = (pinned: string | undefined, offered: string | undefined, fits: (offered: string) => boolean): PqPinVerdict => {
    if (offered === undefined || offered === pinned) {
        return { kind: "same" };
    }
    if (pinned !== undefined) {
        return { kind: "mismatch" };
    }
    return fits(offered) ? { kind: "upgrade", pq: offered } : { kind: "same" };
};

export const pqPinVerdict = (key: string, pinned: string | undefined, offered: string | undefined): PqPinVerdict => pinVerdictOf(pinned, offered, (pq) => pqKeyFits(key, pq));

// The same for a signing key (d): an hsig/1 key offered for the Ed25519 key `signKey` against the one pinned for it.
export const signPqPinVerdict = (signKey: string, pinned: string | undefined, offered: string | undefined): PqPinVerdict =>
    pinVerdictOf(pinned, offered, (pq) => signPqKeyFits(signKey, pq));

const FINGERPRINT_LABEL = "intentic-keyring/fingerprint/v2\0";

const grouped = (hex: string): string => hex.toUpperCase().replace(/(.{4})(?=.)/gu, "$1-");

// A readable fingerprint of a public key, for a person comparing what two screens show. With its post-quantum key it is
// the whole SHA-256 over both (rule 6), sixteen groups of four; a classical key alone keeps the short form older builds
// show (its first 8 bytes), so a pairing with one of them still shows the same figures on both screens.
export const keyFingerprint = (key: string, pq?: string): string => {
    if (pq === undefined) {
        return grouped(Buffer.from(key, "base64url").subarray(0, 8).toString("hex"));
    }
    return grouped(
        createHash("sha256")
            .update(FINGERPRINT_LABEL)
            .update(Buffer.from(key, "base64url"))
            .update(Buffer.from(pq, "base64url"))
            .digest("hex"),
    );
};

const PHONE_FINGERPRINT_LABEL = "intentic-keyring/phone-fingerprint/v2\0";

// What a phone's pairing shows on both screens: before post-quantum keys, the first 8 bytes of SHA-256 over its presence
// key (X.509 SubjectPublicKeyInfo DER, base64), as older builds show it; with its seal key's post-quantum half, the whole
// SHA-256 over the presence key, the seal key and that half, so the figure the person compares covers every key the
// keyring pins for the phone (rule 6). The phone app's PhoneKeys.kt computes the same.
export const phoneFingerprint = (presence: string, sealKey: string, sealPq?: string): string => {
    const presenceDer = Buffer.from(presence, "base64");
    if (sealPq === undefined) {
        return grouped(createHash("sha256").update(presenceDer).digest().subarray(0, 8).toString("hex"));
    }
    return grouped(
        createHash("sha256")
            .update(PHONE_FINGERPRINT_LABEL)
            .update(presenceDer)
            .update(Buffer.from(sealKey, "base64url"))
            .update(Buffer.from(sealPq, "base64url"))
            .digest("hex"),
    );
};

// The two fingerprints a pairing shows, each side's over what the other holds: both with their post-quantum keys when
// both sides have one, both classical otherwise. A side that never learns the other's post-quantum key (an older build,
// or one behind an older relay) shows the classical pair, and so does this one, so the two screens agree.
export interface PairingFingerprints {
    readonly self: string;
    readonly peer: string;
}

export const pairingFingerprints = (self: SealRecipient, peer: SealRecipient): PairingFingerprints => {
    const both = self.pq !== undefined && peer.pq !== undefined;
    return { self: keyFingerprint(self.key, both ? self.pq : undefined), peer: keyFingerprint(peer.key, both ? peer.pq : undefined) };
};
