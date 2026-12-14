// allow(crypto-primitives): s2s/1 signatures are verified for what they made, and an s2s/1 key signs the one vouch for its s2s/2 successor; s2s/2 signs with hsig/1
import { ed25519 } from "@noble/curves/ed25519.js";
// allow(crypto-primitives): ML-DSA-65, the post-quantum half of the same s2s/1 signatures
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import {
    type HybridSig,
    S2S_INFO,
    type S2sAnySigningKeys,
    type S2sRecoveryKeysV2,
    type S2sRootSig,
    type S2sSignature,
    type S2sSigningKeys,
    type S2sSigV2,
} from "../../schemas/s2s-identity.js";
import { type HsigKeyPair, hsigPublicFromBytes, hsigSigFromBytes, hsigSign, hsigSigToBytes, hsigVerify, type SigSuite } from "../crypto/hsig.js";
import { concatBytes, fromBase64Url, toBase64Url, utf8 } from "./canonical.js";
import type { ExtensionSignDomain } from "./extension-sign.js";
import { type S2sKeySetV2, suiteKeysOf } from "./keys.js";

// Hybrid signatures, and every one names what it is for (its domain), so one made over an identity document can never be
// passed off as one over an envelope or a session.
//
// s2s/2 (2026-12-01) signs with hsig/1 (Ed25519 and ML-DSA-87, protocol/crypto/hsig.ts) under the suite's domain
// `s2s/2:<domain>`, over "intentic-sig/1 s2s/2:<domain>\n" ‖ message; an s2s/2 recovery key signs with hsig-root/1 under
// the same domain. An extension's record signs under the one domain `s2s/2:ext`, its message opening with the extension's
// own domain and a newline (`ext:<publisher.name>/<purpose>\n`), since an extension id has no length bound a suite
// domain could hold; no core domain is `ext`, so no extension's signature verifies as one of the core's.
//
// s2s/1 signed Ed25519 and ML-DSA-65 over "intentic-s2s/1 <domain>\n" ‖ message (hybridSign): kept to verify what it
// made, and for the one vouch an s2s/1 key set (or recovery key) makes for the s2s/2 key set that follows it.

// `listing` (2026-12-14, protocol/s2s/listing-statement.ts): a sandbox's consent to be listed on a platform other than its
// home, and its withdrawal from one.
export const SIGN_DOMAINS = ["identity", "identity-prev", "envelope", "session", "attestation", "card", "listing"] as const;
export type SignDomain = (typeof SIGN_DOMAINS)[number];

// The secret signing keys of s2s/1, raw: an Ed25519 seed and an expanded ML-DSA-65 secret key (keys.ts secretKeysOf, or an
// s2s/1 recovery key).
export interface SigningSecret {
    readonly ed25519: Uint8Array;
    readonly mldsa65: Uint8Array;
}

// What s2s/1 signed: the protocol, the domain and a newline, then the message.
export const signedBytes = (domain: SignDomain | ExtensionSignDomain, message: Uint8Array): Uint8Array => concatBytes(utf8(`${S2S_INFO} ${domain}\n`), message);

/** An s2s/1 signature. Only the vouch an s2s/1 key makes for its s2s/2 successor is made with it now. */
export const hybridSign = (domain: SignDomain | ExtensionSignDomain, message: Uint8Array, secret: SigningSecret): HybridSig => {
    const bytes = signedBytes(domain, message);
    return { ed25519: toBase64Url(ed25519.sign(bytes, secret.ed25519)), mldsa65: toBase64Url(ml_dsa65.sign(bytes, secret.mldsa65)) };
};

const verifiesWith = (verify: () => boolean): boolean => {
    try {
        return verify();
    } catch {
        // allow(silent-catch): a key or signature of the wrong length throws in the library; it verifies nothing.
        return false;
    }
};

/** True only when both halves of an s2s/1 signature verify over the domain's bytes with these keys; any malformed part is false. */
export const hybridVerify = (domain: SignDomain | ExtensionSignDomain, message: Uint8Array, sig: HybridSig, keys: S2sSigningKeys): boolean => {
    const parts = {
        edSig: fromBase64Url(sig.ed25519),
        dsaSig: fromBase64Url(sig.mldsa65),
        edKey: fromBase64Url(keys.ed25519),
        dsaKey: fromBase64Url(keys.mldsa65),
    };
    const { edSig, dsaSig, edKey, dsaKey } = parts;
    if (edSig === undefined || dsaSig === undefined || edKey === undefined || dsaKey === undefined) {
        return false;
    }
    const bytes = signedBytes(domain, message);
    // RFC 8032's strict reading, not ZIP 215's: one signature per message and key, no other encodings of it.
    return verifiesWith(() => ed25519.verify(edSig, bytes, edKey, { zip215: false })) && verifiesWith(() => ml_dsa65.verify(dsaSig, bytes, dsaKey));
};

// The suite domain an s2s/2 signature is made under, and the message as signed: an extension's opens with its own domain.
const EXTENSION_SUITE_DOMAIN = "s2s/2:ext";
const suiteMessage = (domain: SignDomain | ExtensionSignDomain, message: Uint8Array): { readonly domain: string; readonly message: Uint8Array } =>
    domain.startsWith("ext:") ? { domain: EXTENSION_SUITE_DOMAIN, message: concatBytes(utf8(`${domain}\n`), message) } : { domain: `s2s/2:${domain}`, message };

const signWith = (domain: SignDomain | ExtensionSignDomain, message: Uint8Array, keys: HsigKeyPair): Uint8Array => {
    const signed = suiteMessage(domain, message);
    return hsigSigToBytes(hsigSign(signed.domain, signed.message, keys));
};

const verifyWith = (suite: SigSuite, domain: SignDomain | ExtensionSignDomain, message: Uint8Array, sig: string, key: string): boolean => {
    const sigBytes = fromBase64Url(sig);
    const keyBytes = fromBase64Url(key);
    const parsedSig = sigBytes === undefined ? undefined : hsigSigFromBytes(suite, sigBytes);
    const parsedKey = keyBytes === undefined ? undefined : hsigPublicFromBytes(suite, keyBytes);
    if (parsedSig === undefined || parsedKey === undefined) {
        return false;
    }
    const signed = suiteMessage(domain, message);
    return hsigVerify(suite, signed.domain, signed.message, parsedSig, parsedKey);
};

/** An s2s/2 signature by this key set: hsig/1 over the message, for what it is. */
export const s2sSign = (domain: SignDomain | ExtensionSignDomain, message: Uint8Array, keySet: S2sKeySetV2): S2sSigV2 => ({
    hsig: toBase64Url(signWith(domain, message, suiteKeysOf(keySet.secret).sig)),
});

/**
 * True only when `sig` is these keys' signature over the message for this domain: an hsig/1 one under an s2s/2 key set's
 * keys, or an s2s/1 one under an s2s/1 key set's (what was signed before s2s/2 still verifies). A signature of one version
 * under keys of the other, and anything malformed, is false.
 */
export const s2sVerify = (domain: SignDomain | ExtensionSignDomain, message: Uint8Array, sig: S2sSignature, keys: S2sAnySigningKeys): boolean => {
    if ("hsig" in sig) {
        return "hsig" in keys && verifyWith("hsig/1", domain, message, sig.hsig, keys.hsig);
    }
    return "ed25519" in keys && hybridVerify(domain, message, sig, keys);
};

/** An s2s/2 recovery key's signature: hsig-root/1 over the message, for what it is. Seconds of work: made once per recovery. */
export const rootSign = (domain: SignDomain, message: Uint8Array, keys: HsigKeyPair): S2sRootSig => ({ hsigRoot: toBase64Url(signWith(domain, message, keys)) });

/** True only when `sig` is this s2s/2 recovery key's hsig-root/1 signature over the message for this domain. */
export const rootVerify = (domain: SignDomain, message: Uint8Array, sig: S2sRootSig, keys: S2sRecoveryKeysV2): boolean =>
    verifyWith("hsig-root/1", domain, message, sig.hsigRoot, keys.hsigRoot);
