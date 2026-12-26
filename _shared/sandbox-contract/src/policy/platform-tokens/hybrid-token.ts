import { createPrivateKey, createPublicKey, randomBytes, sign as edSign, verify as edVerify } from "node:crypto";
import {
    HSIG_SEED_BYTES,
    HSIG_SUITE,
    type HsigKeyPair,
    type HsigPublicKey,
    hsigKeyPairFromSeed,
    hsigPublicFromBytes,
    hsigPublicToBytes,
    hsigSign,
    hsigSigFromBytes,
    hsigSigToBytes,
    hsigVerify,
} from "../../protocol/crypto/index.js";
import { HYBRID_TOKEN_DOMAINS, type HybridTokenPrefix } from "./hybrid-token-names.js";

/* THE PLATFORM'S HYBRID TOKENS (2026-12-01). Each signed token the
 * platform hands out has a second version beside its Ed25519 one, signed with hsig/1 (Ed25519 and ML-DSA-87, both
 * required): the identity assertion `pa2`, the sandbox pass `sp2`, the reachability grant `ig2`, the owner ticket `ot2`
 * and the adoption ticket `at2`. The payload is the same JSON as version 1's; the signature is hsig/1's over the payload
 * under a domain per kind (below), which takes the place of the `pa1.` prefix version 1 signs, so a signature made for
 * one kind never verifies as another. The shape is still `<prefix>.<payload>.<signature>`, three base64url parts, so a
 * reader that predates version 2 refuses one by its prefix, never by its shape.
 *
 * Keys travel as text: a signing key is hsig/1's 64-byte seed, a public key its 2624 bytes (Ed25519's first), each
 * base64url. Who gets which version is decided where each is minted and verified, not here. */

export { DAEMON_HYBRID_TOKENS, type DaemonHybridToken, HYBRID_TOKEN_DOMAINS, type HybridTokenPrefix } from "./hybrid-token-names.js";

const base64url = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64url");

// The key pair a configured seed stands for; throws for text that is not one 64-byte seed, so a mistyped key is said
// where it is read rather than at the first token nobody can verify.
export const hybridSigningKeyOf = (seedText: string): HsigKeyPair => {
    const seed = Buffer.from(seedText.trim(), "base64url");
    if (seed.length !== HSIG_SEED_BYTES) {
        throw new Error(`a hybrid signing key is a ${HSIG_SEED_BYTES}-byte hsig/1 seed in base64url, not ${seed.length} bytes`);
    }
    return hsigKeyPairFromSeed(HSIG_SUITE, seed);
};

// A fresh seed, as text: what an operator puts in IDENTITY_SIGNING_KEY_PQ or INGRESS_SIGNING_KEY_PQ.
export const newHybridSigningKey = (): string => base64url(randomBytes(HSIG_SEED_BYTES));

// The public key a text stands for, or undefined when it is not one hsig/1 public key.
export const hybridPublicKeyOf = (text: string): HsigPublicKey | undefined => hsigPublicFromBytes(HSIG_SUITE, Buffer.from(text.trim(), "base64url"));

// A public key as fields and env vars carry it.
export const hybridPublicKeyText = (key: HsigPublicKey): string => base64url(hsigPublicToBytes(key));

// A token of kind `prefix` over `payload`.
export const signHybridToken = (prefix: HybridTokenPrefix, payload: Uint8Array, keys: HsigKeyPair): string =>
    `${prefix}.${base64url(payload)}.${base64url(hsigSigToBytes(hsigSign(HYBRID_TOKEN_DOMAINS[prefix], payload, keys)))}`;

// The payload of a token of kind `prefix` that `key` signed, or undefined for anything else: another prefix, another
// shape, a signature of the wrong length, made under another domain or by another key.
export const openHybridToken = (prefix: HybridTokenPrefix, token: string, key: HsigPublicKey): Buffer | undefined => {
    const [tokenPrefix, encodedPayload, encodedSignature, ...rest] = token.split(".");
    if (tokenPrefix !== prefix || encodedPayload === undefined || encodedSignature === undefined || rest.length > 0) {
        return undefined;
    }
    const signature = hsigSigFromBytes(HSIG_SUITE, Buffer.from(encodedSignature, "base64url"));
    const payload = Buffer.from(encodedPayload, "base64url");
    return signature !== undefined && hsigVerify(HSIG_SUITE, HYBRID_TOKEN_DOMAINS[prefix], payload, signature, key) ? payload : undefined;
};

// The version-1 tokens, Ed25519 alone under a PEM key. An assertion and a pass sign their prefix too, so neither is a valid
// signature over anything else the same key signs; a grant and an owner ticket sign the bare payload.
const CLASSICAL_SIGNS_PREFIX = { pa1: true, sp1: true, ig1: false, ot1: false } as const;
export type ClassicalTokenPrefix = keyof typeof CLASSICAL_SIGNS_PREFIX;
const classicalSigned = (prefix: ClassicalTokenPrefix, payload: Uint8Array): Uint8Array =>
    CLASSICAL_SIGNS_PREFIX[prefix] ? Buffer.concat([Buffer.from(`${prefix}.`, "utf8"), payload]) : payload;

export const signClassicalToken = (prefix: ClassicalTokenPrefix, payload: Uint8Array, privateKeyPem: string): string => {
    // allow(crypto-primitives): version 1, minted for a peer that has not said it verifies version 2
    const signature = edSign(null, classicalSigned(prefix, payload), createPrivateKey(privateKeyPem));
    return `${prefix}.${base64url(payload)}.${base64url(signature)}`;
};

// As openHybridToken, for a version-1 token; a key that does not parse opens nothing.
export const openClassicalToken = (prefix: ClassicalTokenPrefix, token: string, publicKeyPem: string): Buffer | undefined => {
    const [tokenPrefix, encodedPayload, encodedSignature, ...rest] = token.split(".");
    if (tokenPrefix !== prefix || encodedPayload === undefined || encodedSignature === undefined || rest.length > 0) {
        return undefined;
    }
    const payload = Buffer.from(encodedPayload, "base64url");
    try {
        // allow(crypto-primitives): `ig1` is taken for good, a self-hosted container keeping its grant in its env for life; the rest are read until an announce answer hands the daemon the platform's hybrid key (refusesClassical)
        return edVerify(null, classicalSigned(prefix, payload), createPublicKey(publicKeyPem), Buffer.from(encodedSignature, "base64url")) ? payload : undefined;
    } catch {
        // allow(silent-catch): a key or signature that does not parse verifies nothing: the token is invalid, said as undefined.
        return undefined;
    }
};
