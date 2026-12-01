// THE SUITES (docs/architecture/cryptography.md): the one choice of algorithms for each use, named so every format that
// carries one says which. A suite never changes once shipped; a stronger choice is a new id beside it, read alongside the
// old until the old one's horizon.

// Public-key encryption and key agreement: X25519 and ML-KEM-1024, their secrets combined by HKDF-SHA256 (hkem.ts).
export const HKEM_SUITE = "hkem/1";
// Signatures made often (tokens, grants, envelopes, identity documents): Ed25519 and ML-DSA-87, both must verify.
export const HSIG_SUITE = "hsig/1";
// Signatures made rarely by keys that anchor others (a recovery key, the release key): Ed25519 and SLH-DSA-SHA2-256s,
// which rests on hash functions alone and on no lattice.
export const HSIG_ROOT_SUITE = "hsig-root/1";

export type CryptoSuite = typeof HKEM_SUITE | typeof HSIG_SUITE | typeof HSIG_ROOT_SUITE;

// Byte lengths, fixed per algorithm, so a concatenation splits without a length prefix.
export const X25519_BYTES = 32;
export const ED25519_PUBLIC_BYTES = 32;
export const ED25519_SEED_BYTES = 32;
export const ED25519_SIG_BYTES = 64;
export const MLKEM1024_SEED_BYTES = 64;
export const MLKEM1024_PUBLIC_BYTES = 1568;
export const MLKEM1024_SECRET_BYTES = 3168;
export const MLKEM1024_CIPHERTEXT_BYTES = 1568;
export const MLDSA87_SEED_BYTES = 32;
export const MLDSA87_PUBLIC_BYTES = 2592;
export const MLDSA87_SIG_BYTES = 4627;
export const SLHDSA256S_SEED_BYTES = 96;
export const SLHDSA256S_PUBLIC_BYTES = 64;
export const SLHDSA256S_SIG_BYTES = 29_792;
export const AEAD_KEY_BYTES = 32;
export const AEAD_NONCE_BYTES = 12;
export const AEAD_TAG_BYTES = 16;

// hkem/1's whole seed (the X25519 secret, then ML-KEM's d ‖ z), public key and encapsulation, each a fixed concatenation.
export const HKEM_SEED_BYTES = X25519_BYTES + MLKEM1024_SEED_BYTES;
export const HKEM_PUBLIC_BYTES = X25519_BYTES + MLKEM1024_PUBLIC_BYTES;
export const HKEM_ENC_BYTES = X25519_BYTES + MLKEM1024_CIPHERTEXT_BYTES;
// hsig/1's seed (Ed25519's, then ML-DSA-87's), public key and signature.
export const HSIG_SEED_BYTES = ED25519_SEED_BYTES + MLDSA87_SEED_BYTES;
export const HSIG_PUBLIC_BYTES = ED25519_PUBLIC_BYTES + MLDSA87_PUBLIC_BYTES;
export const HSIG_SIG_BYTES = ED25519_SIG_BYTES + MLDSA87_SIG_BYTES;
// hsig-root/1's seed (Ed25519's, then SLH-DSA's three 32-byte seeds), public key and signature.
export const HSIG_ROOT_SEED_BYTES = ED25519_SEED_BYTES + SLHDSA256S_SEED_BYTES;
export const HSIG_ROOT_PUBLIC_BYTES = ED25519_PUBLIC_BYTES + SLHDSA256S_PUBLIC_BYTES;
export const HSIG_ROOT_SIG_BYTES = ED25519_SIG_BYTES + SLHDSA256S_SIG_BYTES;

// The label hkem/1's salt opens with, NUL-terminated so no context can extend it.
export const HKEM_SALT_LABEL = "intentic-hkem/1\u0000";
// What every hsig/1 and hsig-root/1 signature is over: this prefix, a space, the domain, a newline, then the message.
export const SIG_PREFIX = "intentic-sig/1";
