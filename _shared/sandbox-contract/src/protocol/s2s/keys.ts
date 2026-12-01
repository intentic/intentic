// allow(crypto-primitives): s2s/1 key sets (Ed25519 and ML-DSA-65, X25519 and ML-KEM-768) are still read, and vouch once for the s2s/2 set that follows them
import { ed25519, x25519 } from "@noble/curves/ed25519.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { randomBytes } from "@noble/hashes/utils.js";
// allow(crypto-primitives): ML-DSA-65, the signing half of the same s2s/1 key sets
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
// allow(crypto-primitives): ML-KEM-768, the agreement half of the same s2s/1 key sets
import { ml_kem768 } from "@noble/post-quantum/ml-kem.js";
import {
    S2S_FINGERPRINT_PREFIX,
    S2S_FINGERPRINT_PREFIX_V2,
    S2S_RECOVERY_PREFIX,
    S2S_RECOVERY_PREFIX_V2,
    S2S_RECOVERY_SECRET_PREFIX,
    S2S_RECOVERY_SECRET_PREFIX_V2,
    type S2sAnyPublicKeys,
    type S2sPublicKeys,
    type S2sPublicKeysV2,
    type S2sRecoveryKeysV2,
    type S2sSigningKeys,
} from "../../schemas/s2s-identity.js";
import { type HkemKeyPair, hkemKeyPairFromSeed, hkemPublicToBytes, hkemSeed } from "../crypto/hkem.js";
import { type HsigKeyPair, hsigKeyPairFromSeed, hsigPublicToBytes } from "../crypto/hsig.js";
import { HKEM_SEED_BYTES, HSIG_ROOT_SEED_BYTES, HSIG_SEED_BYTES } from "../crypto/suites.js";
import { canonicalBytes, concatBytes, fromBase64Url, toBase32, toBase64Url } from "./canonical.js";

// A sandbox's hybrid key set. Under s2s/2 (2026-12-01, docs/architecture/cryptography.md) it is two suite keys: an hsig/1
// key to sign (Ed25519 and ML-DSA-87) and an hkem/1 key to agree keys (X25519 and ML-KEM-1024), kept as their two seeds
// (64 and 96 bytes), which is all that has to be stored; the expanded keys are derived again on load and held in memory.
// A key set from s2s/1 (Ed25519 and ML-DSA-65, X25519 and ML-KEM-768, four seeds) is still read: a sandbox keeps one among
// its previous key sets, and its first s2s/2 key set is vouched for by it. Nothing new is signed or sealed under one but
// that vouch (identity-doc.ts vouchFor).

// The secret half, base64url: s2s/1's four seeds, or s2s/2's two.
export interface S2sSecretSeedsV1 {
    readonly ed25519: string;
    readonly mldsa65: string;
    readonly x25519: string;
    readonly mlkem768: string;
}
export interface S2sSecretSeedsV2 {
    // hsig/1's seed: Ed25519's then ML-DSA-87's, 64 bytes.
    readonly hsig: string;
    // hkem/1's seed: X25519's then ML-KEM-1024's d ‖ z, 96 bytes.
    readonly hkem: string;
}
export type S2sSecretSeeds = S2sSecretSeedsV1 | S2sSecretSeedsV2;

// A key set as one holds it to sign and open: the public keys and fingerprint it publishes, the seeds it stores.
export interface S2sKeySetV1 {
    readonly v: 1;
    readonly public: S2sPublicKeys;
    readonly secret: S2sSecretSeedsV1;
    readonly fingerprint: string;
}
export interface S2sKeySetV2 {
    readonly v: 2;
    readonly public: S2sPublicKeysV2;
    readonly secret: S2sSecretSeedsV2;
    readonly fingerprint: string;
}
export type S2sKeySet = S2sKeySetV1 | S2sKeySetV2;

// An s2s/1 key set's expanded secret keys, raw: what its signing and decapsulation took.
export interface S2sSecretKeys {
    readonly ed25519: Uint8Array;
    readonly mldsa65: Uint8Array;
    readonly x25519: Uint8Array;
    readonly mlkem768: Uint8Array;
}

// An s2s/2 key set's expanded keys, as the suites take them.
export interface S2sSuiteKeys {
    readonly sig: HsigKeyPair;
    readonly kem: HkemKeyPair;
}

// A recovery key: a signing key alone, which only ever signs a new key set's `prev`. An s2s/1 one is Ed25519 and ML-DSA-65
// (`isrs1.`); one made from s2s/2 on is an hsig-root/1 key (`isrs2.`), which rests on hash functions and on no lattice.
export interface S2sRecoveryKeyV1 {
    readonly v: 1;
    readonly public: S2sSigningKeys;
    readonly fingerprint: string;
    // The two seeds as one string to keep off the sandbox: `isrs1.` and the base64url of ed25519 ‖ mldsa65.
    readonly secret: string;
    readonly ed25519: Uint8Array;
    readonly mldsa65: Uint8Array;
}
export interface S2sRecoveryKeyV2 {
    readonly v: 2;
    readonly public: S2sRecoveryKeysV2;
    readonly fingerprint: string;
    // The seed as one string to keep off the sandbox: `isrs2.` and the base64url of hsig-root/1's 128-byte seed.
    readonly secret: string;
    readonly keys: HsigKeyPair;
}
export type S2sRecoveryKey = S2sRecoveryKeyV1 | S2sRecoveryKeyV2;

// The source of fresh bytes, a parameter so a test can make a key set it can name.
export type RandomBytes = (length: number) => Uint8Array;

const SEED_BYTES = { ed25519: 32, mldsa65: 32, x25519: 32, mlkem768: 64 } as const;

const fingerprintWith = <T>(prefix: string, keys: T): string => `${prefix}${toBase32(sha256(canonicalBytes(keys)))}`;

const isV2Keys = (keys: S2sAnyPublicKeys): keys is S2sPublicKeysV2 => "hkem" in keys;

/**
 * A key set's fingerprint: `isk2:` (s2s/2) or `isk1:` (s2s/1) and the base32 of the SHA-256 over its canonical public
 * keys, the algorithms' alone: a field a later build adds beside them moves no fingerprint.
 */
export const fingerprintOf = (keys: S2sAnyPublicKeys): string =>
    isV2Keys(keys)
        ? fingerprintWith(S2S_FINGERPRINT_PREFIX_V2, { hsig: keys.hsig, hkem: keys.hkem })
        : fingerprintWith(S2S_FINGERPRINT_PREFIX, { ed25519: keys.ed25519, mldsa65: keys.mldsa65, x25519: keys.x25519, mlkem768: keys.mlkem768 });

/** A recovery key's fingerprint: `isr2:` or `isr1:` and the base32 of the SHA-256 over its canonical public signing keys. */
export const recoveryFingerprintOf = (keys: S2sSigningKeys | S2sRecoveryKeysV2): string =>
    "hsigRoot" in keys
        ? fingerprintWith(S2S_RECOVERY_PREFIX_V2, { hsigRoot: keys.hsigRoot })
        : fingerprintWith(S2S_RECOVERY_PREFIX, { ed25519: keys.ed25519, mldsa65: keys.mldsa65 });

const seedBytes = (seed: string, length: number, what: string): Uint8Array => {
    const bytes = fromBase64Url(seed);
    if (bytes?.length !== length) {
        throw new Error(`s2s key set: the ${what} seed is not ${length} bytes of base64url`);
    }
    return bytes;
};

interface ExpandedV1 {
    readonly set: S2sKeySetV1;
    readonly secret: S2sSecretKeys;
}
interface ExpandedV2 {
    readonly set: S2sKeySetV2;
    readonly suite: S2sSuiteKeys;
}

// ML-DSA's key derivation costs milliseconds, so the few key sets a daemon holds are expanded once.
const EXPANDED_KEPT = 8;
const expanded = new Map<string, ExpandedV1 | ExpandedV2>();

const remember = <T extends ExpandedV1 | ExpandedV2>(key: string, made: T): T => {
    if (expanded.size >= EXPANDED_KEPT) {
        const oldest = expanded.keys().next();
        if (oldest.done !== true) {
            expanded.delete(oldest.value);
        }
    }
    expanded.set(key, made);
    return made;
};

const expandV1 = (seeds: S2sSecretSeedsV1): ExpandedV1 => {
    const key = `1.${seeds.ed25519}.${seeds.mldsa65}.${seeds.x25519}.${seeds.mlkem768}`;
    const known = expanded.get(key);
    if (known !== undefined && "secret" in known) {
        return known;
    }
    const edSeed = seedBytes(seeds.ed25519, SEED_BYTES.ed25519, "ed25519");
    const dsa = ml_dsa65.keygen(seedBytes(seeds.mldsa65, SEED_BYTES.mldsa65, "mldsa65"));
    const xSecret = seedBytes(seeds.x25519, SEED_BYTES.x25519, "x25519");
    const kem = ml_kem768.keygen(seedBytes(seeds.mlkem768, SEED_BYTES.mlkem768, "mlkem768"));
    const publicKeys: S2sPublicKeys = {
        ed25519: toBase64Url(ed25519.getPublicKey(edSeed)),
        mldsa65: toBase64Url(dsa.publicKey),
        x25519: toBase64Url(x25519.getPublicKey(xSecret)),
        mlkem768: toBase64Url(kem.publicKey),
    };
    return remember(key, {
        set: { v: 1, public: publicKeys, secret: seeds, fingerprint: fingerprintOf(publicKeys) },
        secret: { ed25519: edSeed, mldsa65: dsa.secretKey, x25519: xSecret, mlkem768: kem.secretKey },
    });
};

const expandV2 = (seeds: S2sSecretSeedsV2): ExpandedV2 => {
    const key = `2.${seeds.hsig}.${seeds.hkem}`;
    const known = expanded.get(key);
    if (known !== undefined && "suite" in known) {
        return known;
    }
    const sig = hsigKeyPairFromSeed("hsig/1", seedBytes(seeds.hsig, HSIG_SEED_BYTES, "hsig/1"));
    const kem = hkemKeyPairFromSeed(seedBytes(seeds.hkem, HKEM_SEED_BYTES, "hkem/1"));
    const publicKeys: S2sPublicKeysV2 = { hsig: toBase64Url(hsigPublicToBytes(sig.public)), hkem: toBase64Url(hkemPublicToBytes(kem.public)) };
    return remember(key, { set: { v: 2, public: publicKeys, secret: seeds, fingerprint: fingerprintOf(publicKeys) }, suite: { sig, kem } });
};

const isV2Seeds = (seeds: S2sSecretSeeds): seeds is S2sSecretSeedsV2 => "hsig" in seeds;

/** The key set the seeds derive: its public keys and fingerprint. Throws on a seed of the wrong length. */
export function keySetFromSeeds(seeds: S2sSecretSeedsV2): S2sKeySetV2;
export function keySetFromSeeds(seeds: S2sSecretSeedsV1): S2sKeySetV1;
export function keySetFromSeeds(seeds: S2sSecretSeeds): S2sKeySet;
export function keySetFromSeeds(seeds: S2sSecretSeeds): S2sKeySet {
    return isV2Seeds(seeds) ? expandV2(seeds).set : expandV1(seeds).set;
}

/** An s2s/1 key set's expanded secret keys: what its read paths (and the one vouch it makes for its successor) take. */
export const secretKeysOf = (seeds: S2sSecretSeedsV1): S2sSecretKeys => expandV1(seeds).secret;

/** An s2s/2 key set's expanded keys, for signing (hsig/1) and opening (hkem/1). */
export const suiteKeysOf = (seeds: S2sSecretSeedsV2): S2sSuiteKeys => expandV2(seeds).suite;

/** A fresh s2s/2 key set from fresh seeds: the only kind this build makes. */
export const generateKeySet = (random: RandomBytes = randomBytes): S2sKeySetV2 =>
    keySetFromSeeds({ hsig: toBase64Url(random(HSIG_SEED_BYTES)), hkem: toBase64Url(hkemSeed(random)) });

const recoveryV1From = (edSeed: Uint8Array, dsaSeed: Uint8Array): S2sRecoveryKeyV1 => {
    const dsa = ml_dsa65.keygen(dsaSeed);
    const publicKeys: S2sSigningKeys = { ed25519: toBase64Url(ed25519.getPublicKey(edSeed)), mldsa65: toBase64Url(dsa.publicKey) };
    return {
        v: 1,
        public: publicKeys,
        fingerprint: recoveryFingerprintOf(publicKeys),
        secret: `${S2S_RECOVERY_SECRET_PREFIX}${toBase64Url(concatBytes(edSeed, dsaSeed))}`,
        ed25519: edSeed,
        mldsa65: dsa.secretKey,
    };
};

const recoveryV2From = (seed: Uint8Array): S2sRecoveryKeyV2 => {
    const keys = hsigKeyPairFromSeed("hsig-root/1", seed);
    const publicKeys: S2sRecoveryKeysV2 = { hsigRoot: toBase64Url(hsigPublicToBytes(keys.public)) };
    return { v: 2, public: publicKeys, fingerprint: recoveryFingerprintOf(publicKeys), secret: `${S2S_RECOVERY_SECRET_PREFIX_V2}${toBase64Url(seed)}`, keys };
};

/** A fresh recovery key, hsig-root/1. Its `secret` is shown once and kept off the sandbox; only its public half and fingerprint stay. */
export const generateRecoveryKey = (random: RandomBytes = randomBytes): S2sRecoveryKeyV2 => recoveryV2From(random(HSIG_ROOT_SEED_BYTES));

/**
 * The recovery key a pasted secret stands for, or undefined when it is not one (surrounding whitespace forgiven): one
 * made from s2s/2 on (`isrs2.`), or one kept from before it (`isrs1.`), which still recovers the sandbox it was made for.
 */
export const recoveryKeyFromSecret = (secret: string): S2sRecoveryKey | undefined => {
    const text = secret.trim();
    if (text.startsWith(S2S_RECOVERY_SECRET_PREFIX_V2)) {
        const seed = fromBase64Url(text.slice(S2S_RECOVERY_SECRET_PREFIX_V2.length));
        return seed?.length === HSIG_ROOT_SEED_BYTES ? recoveryV2From(seed) : undefined;
    }
    if (!text.startsWith(S2S_RECOVERY_SECRET_PREFIX)) {
        return undefined;
    }
    const seeds = fromBase64Url(text.slice(S2S_RECOVERY_SECRET_PREFIX.length));
    if (seeds?.length !== SEED_BYTES.ed25519 + SEED_BYTES.mldsa65) {
        return undefined;
    }
    return recoveryV1From(seeds.slice(0, SEED_BYTES.ed25519), seeds.slice(SEED_BYTES.ed25519));
};
