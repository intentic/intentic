import { gcm } from "@noble/ciphers/aes.js";
import { x25519 } from "@noble/curves/ed25519.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { concatBytes, randomBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { ml_kem1024 } from "@noble/post-quantum/ml-kem.js";
import {
    AEAD_KEY_BYTES,
    AEAD_NONCE_BYTES,
    AEAD_TAG_BYTES,
    HKEM_ENC_BYTES,
    HKEM_PUBLIC_BYTES,
    HKEM_SALT_LABEL,
    HKEM_SEED_BYTES,
    MLKEM1024_CIPHERTEXT_BYTES,
    MLKEM1024_PUBLIC_BYTES,
    X25519_BYTES,
} from "./suites.js";

// hkem/1 (docs/architecture/cryptography.md): public-key encryption that holds while either X25519 or ML-KEM-1024 does.
// A sender makes an ephemeral X25519 exchange and an ML-KEM-1024 encapsulation to the receiver's two keys, and both
// shared secrets go into one HKDF-SHA256:
//
//   ikm  = ss_mlkem ‖ ss_x25519
//   salt = SHA-256("intentic-hkem/1\0" ‖ ct_x25519 ‖ pk_x25519 ‖ SHA-256(ct_mlkem) ‖ SHA-256(pk_mlkem) ‖ SHA-256(context))
//   key  = HKDF-SHA256(ikm, salt, info, 32)
//
// The salt binds both ciphertexts and both receiver keys into the key (X-Wing's lesson: ML-KEM binds its own ciphertext,
// X25519 binds nothing), and `context` is the caller's transcript, so a key derived for one message or purpose is never
// the key of another. `info` names the use. Defined over bytes alone so the Rust (`_shared/pq-suite`) and Kotlin ports
// derive the same key; golden/crypto-suites.json holds them to it.

// A receiver's public key: its X25519 key and its ML-KEM-1024 encapsulation key.
export interface HkemPublicKey {
    readonly x25519: Uint8Array;
    readonly mlkem1024: Uint8Array;
}

// A receiver's key pair as held to open: the public half (the salt is over it) and the two secret keys, expanded.
export interface HkemKeyPair {
    readonly public: HkemPublicKey;
    readonly x25519: Uint8Array;
    readonly mlkem1024: Uint8Array;
}

// What a sender sends for one agreement: its ephemeral X25519 public key and the ML-KEM-1024 ciphertext.
export interface HkemEncapsulation {
    readonly x25519: Uint8Array;
    readonly mlkem1024: Uint8Array;
}

// A copy of `bytes[start, end)`. Never `bytes.slice`: on a Node Buffer that is a view into its pool, so a key read from one
// would change under the caller's feet when the pool is reused.
const copyOf = (bytes: Uint8Array, start: number, end?: number): Uint8Array => Uint8Array.prototype.slice.call(bytes, start, end);

// The source of fresh bytes, a parameter so a test can pin every random choice.
export type RandomSource = (length: number) => Uint8Array;

const exact = (bytes: Uint8Array, length: number, what: string): Uint8Array => {
    if (bytes.length !== length) {
        throw new Error(`hkem/1: ${what} is ${bytes.length} bytes, not ${length}`);
    }
    return bytes;
};

// The key pair a 96-byte seed derives: the X25519 secret is its first 32 bytes, ML-KEM-1024's d ‖ z the other 64. The
// seed is all a holder has to store.
export const hkemKeyPairFromSeed = (seed: Uint8Array): HkemKeyPair => {
    exact(seed, HKEM_SEED_BYTES, "the seed");
    const xSecret = copyOf(seed, 0, X25519_BYTES);
    const kem = ml_kem1024.keygen(copyOf(seed, X25519_BYTES));
    return { public: { x25519: x25519.getPublicKey(xSecret), mlkem1024: kem.publicKey }, x25519: xSecret, mlkem1024: kem.secretKey };
};

// A fresh seed.
export const hkemSeed = (random: RandomSource = randomBytes): Uint8Array => random(HKEM_SEED_BYTES);

// The public key as one string of bytes, X25519's first: what a wire field carries.
export const hkemPublicToBytes = (key: HkemPublicKey): Uint8Array =>
    concatBytes(exact(key.x25519, X25519_BYTES, "the X25519 key"), exact(key.mlkem1024, MLKEM1024_PUBLIC_BYTES, "the ML-KEM key"));

// The public key a wire field's bytes stand for, or undefined when they are the wrong length.
export const hkemPublicFromBytes = (bytes: Uint8Array): HkemPublicKey | undefined =>
    bytes.length === HKEM_PUBLIC_BYTES ? { x25519: copyOf(bytes, 0, X25519_BYTES), mlkem1024: copyOf(bytes, X25519_BYTES) } : undefined;

// The encapsulation as one string of bytes, X25519's first.
export const hkemEncToBytes = (enc: HkemEncapsulation): Uint8Array =>
    concatBytes(exact(enc.x25519, X25519_BYTES, "the ephemeral key"), exact(enc.mlkem1024, MLKEM1024_CIPHERTEXT_BYTES, "the ciphertext"));

// The encapsulation a wire field's bytes stand for, or undefined when they are the wrong length.
export const hkemEncFromBytes = (bytes: Uint8Array): HkemEncapsulation | undefined =>
    bytes.length === HKEM_ENC_BYTES ? { x25519: copyOf(bytes, 0, X25519_BYTES), mlkem1024: copyOf(bytes, X25519_BYTES) } : undefined;

// The salt: every ciphertext and receiver key the secrets came from, and the caller's context.
export const hkemSalt = (enc: HkemEncapsulation, to: HkemPublicKey, context: Uint8Array): Uint8Array =>
    sha256(concatBytes(utf8ToBytes(HKEM_SALT_LABEL), enc.x25519, to.x25519, sha256(enc.mlkem1024), sha256(to.mlkem1024), sha256(context)));

const combine = (ssKem: Uint8Array, ssX: Uint8Array, enc: HkemEncapsulation, to: HkemPublicKey, context: Uint8Array, info: string): Uint8Array =>
    hkdf(sha256, concatBytes(ssKem, ssX), hkemSalt(enc, to, context), utf8ToBytes(info), AEAD_KEY_BYTES);

export interface HkemEncapsulated {
    readonly enc: HkemEncapsulation;
    // 32 bytes, for this context and info alone.
    readonly key: Uint8Array;
}

// A fresh agreement to `to`: what to send, and the key both sides will hold. Throws on a malformed receiver key (the
// wrong length, a low-order X25519 point).
export const hkemEncapsulate = (to: HkemPublicKey, context: Uint8Array, info: string, random: RandomSource = randomBytes): HkemEncapsulated => {
    exact(to.x25519, X25519_BYTES, "the X25519 key");
    exact(to.mlkem1024, MLKEM1024_PUBLIC_BYTES, "the ML-KEM key");
    const ephemeral = random(X25519_BYTES);
    const kem = ml_kem1024.encapsulate(to.mlkem1024, random(32));
    const enc: HkemEncapsulation = { x25519: x25519.getPublicKey(ephemeral), mlkem1024: kem.cipherText };
    return { enc, key: combine(kem.sharedSecret, x25519.getSharedSecret(ephemeral, to.x25519), enc, to, context, info) };
};

// The same key on the receiving side, or undefined when the encapsulation is malformed. ML-KEM never fails outright on
// a wrong ciphertext (it yields a wrong secret), so a forged one shows as an AEAD refusal downstream.
export const hkemDecapsulate = (enc: HkemEncapsulation, keys: HkemKeyPair, context: Uint8Array, info: string): Uint8Array | undefined => {
    if (enc.x25519.length !== X25519_BYTES || enc.mlkem1024.length !== MLKEM1024_CIPHERTEXT_BYTES) {
        return undefined;
    }
    try {
        return combine(ml_kem1024.decapsulate(enc.mlkem1024, keys.mlkem1024), x25519.getSharedSecret(keys.x25519, enc.x25519), enc, keys.public, context, info);
    } catch {
        // allow(silent-catch): the library throws on a low-order point or a malformed key; no key derives from it.
        return undefined;
    }
};

// One sealed message: the agreement, the AES-256-GCM nonce, and the ciphertext with its 16-byte tag at the end.
export interface HkemSealed {
    readonly enc: HkemEncapsulation;
    readonly nonce: Uint8Array;
    readonly ciphertext: Uint8Array;
}

// Seals `plaintext` to `to` under a key used once. `context` is the AEAD's associated data as well as the salt's, so
// the box opens only for the same context.
export const hkemSeal = (to: HkemPublicKey, plaintext: Uint8Array, context: Uint8Array, info: string, random: RandomSource = randomBytes): HkemSealed => {
    const { enc, key } = hkemEncapsulate(to, context, info, random);
    const nonce = random(AEAD_NONCE_BYTES);
    return { enc, nonce, ciphertext: gcm(key, nonce, context).encrypt(plaintext) };
};

// The plaintext, or undefined when the box is not for these keys, this context and this info, or was changed.
export const hkemOpen = (sealed: HkemSealed, keys: HkemKeyPair, context: Uint8Array, info: string): Uint8Array | undefined => {
    if (sealed.nonce.length !== AEAD_NONCE_BYTES || sealed.ciphertext.length < AEAD_TAG_BYTES) {
        return undefined;
    }
    const key = hkemDecapsulate(sealed.enc, keys, context, info);
    if (key === undefined) {
        return undefined;
    }
    try {
        return gcm(key, sealed.nonce, context).decrypt(sealed.ciphertext);
    } catch {
        // allow(silent-catch): a wrong key, context or a changed byte fails the tag; that is the refusal.
        return undefined;
    }
};
