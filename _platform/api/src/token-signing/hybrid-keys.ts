import { hkdfSync } from "node:crypto";
import { errorMessage } from "@intentic/base/errors";
import type { HsigKeyPair } from "@intentic/sandbox-contract/crypto";
import type { GrantKeys } from "@intentic/sandbox-contract/ingress-contract";
import { publicKeyPemOf } from "@intentic/sandbox-contract/owner-ticket";
import { hybridPublicKeyText, hybridSigningKeyOf } from "@intentic/sandbox-contract/policy/platform-tokens/hybrid-token";
import type { Config } from "../config.js";

/* THE PLATFORM'S HYBRID KEYS (2026-12-01): an hsig/1 key pair (Ed25519 and ML-DSA-87) beside each of its two Ed25519
 * keys, signing the version-2 tokens (sandbox-contract policy/platform-tokens/hybrid-token.ts). The identity key's twin signs `pa2` and
 * `sp2`; the ingress key's twin signs `ig2`, `ot2` and `at2`. Each is IDENTITY_SIGNING_KEY_PQ or INGRESS_SIGNING_KEY_PQ
 * (hsig/1's 64-byte seed, base64url) when set, and otherwise derived with HKDF from the secret its classical twin rests
 * on, under a label of its own: BETTER_AUTH_SECRET for the identity key (as sign-in.ts derives the Ed25519 one), and
 * INGRESS_SIGNING_KEY itself for the ingress key, so a deployment that sets neither still signs both versions. A derived
 * key changes with that secret: sandboxes learn the identity key's new public half at their next announce, and the edge
 * is told the ingress key's by its operator (INGRESS_PUBLIC_KEY_PQ, which `pnpm --filter @intentic/api pq-keys` prints). */

const IDENTITY_KEY_LABEL_PQ = `intentic identity assertion signing key v2 hsig`;
const INGRESS_KEY_LABEL_PQ = `intentic ingress grant signing key v2 hsig`;

const derivedSeed = (secret: string, label: string): string => Buffer.from(hkdfSync(`sha256`, secret, ``, label, 64)).toString(`base64url`);

// One key pair per seed, kept: ML-DSA-87's key generation costs a few milliseconds, and every token wants the pair.
// allow(module-state): a cache of pure derivations, keyed by what they derive from; a deployment holds two.
const pairs = new Map<string, HsigKeyPair>();
const pairOf = (seed: string): HsigKeyPair => {
    const known = pairs.get(seed);
    if (known !== undefined) {
        return known;
    }
    const pair = hybridSigningKeyOf(seed);
    pairs.set(seed, pair);
    return pair;
};

// The identity key's hybrid twin: the configured seed, else one derived from BETTER_AUTH_SECRET.
// An empty field is unset, as is one a config written before it left out.
export const identitySigningKeyPqOf = (config: Config): HsigKeyPair =>
    pairOf(config.identity.signingKeyPq || derivedSeed(config.betterAuth.secret, IDENTITY_KEY_LABEL_PQ));

// Its public half as the announce answer (`identityKeyPq`) and a hosted machine's env (PLATFORM_IDENTITY_KEY_PQ) carry it.
export const identityKeyPqOf = (config: Config): string => hybridPublicKeyText(identitySigningKeyPqOf(config).public);

// The ingress key's hybrid twin, or undefined on a platform with no ingress key, which signs no grant of either version.
export const ingressSigningKeyPqOf = (config: Config): HsigKeyPair | undefined => {
    if (config.ingress.signingKeyPq) {
        return pairOf(config.ingress.signingKeyPq);
    }
    return config.ingress.signingKey === `` ? undefined : pairOf(derivedSeed(config.ingress.signingKey, INGRESS_KEY_LABEL_PQ));
};

// Its public half, as the edge (INGRESS_PUBLIC_KEY_PQ) and a hosted machine's env (PLATFORM_PUBLIC_KEY_PQ) carry it.
export const ingressKeyPqOf = (config: Config): string | undefined => {
    const pair = ingressSigningKeyPqOf(config);
    return pair === undefined ? undefined : hybridPublicKeyText(pair.public);
};

// Why the configured hybrid keys cannot be used, or undefined when they can (each set one is a 64-byte seed).
export const hybridKeysRefusal = (config: Config): string | undefined => {
    try {
        identitySigningKeyPqOf(config);
        ingressSigningKeyPqOf(config);
        return undefined;
    } catch (error) {
        return `IDENTITY_SIGNING_KEY_PQ or INGRESS_SIGNING_KEY_PQ is not usable: ${errorMessage(error)}`;
    }
};

// Both public halves of the ingress keys, for checking a grant or a ticket of either version.
export const grantKeysOf = (config: Config): GrantKeys => ({
    publicKey: publicKeyPemOf(config.ingress.signingKey),
    publicKeyPq: ingressSigningKeyPqOf(config)?.public,
});
