import { gcm } from "@noble/ciphers/aes.js";
import { sha256 } from "@noble/hashes/sha2.js";
import {
    S2S_INFO,
    S2S_PROTOCOL_V1,
    S2S_RECOVERY_SECRET_PREFIX,
    type S2sIdentityPrev,
    type S2sPublicKeys,
    type SandboxIdentityV1,
} from "../../schemas/s2s-identity.js";
import type { S2sEnvelopeHeaderV1, S2sEnvelopeV1, S2sPayload } from "../../schemas/s2s-wire.js";
import { canonicalBytes, concatBytes, toBase64Url, utf8 } from "./canonical.js";
import type { EnvelopeAddressing } from "./envelope.js";
import type { IdentityFacts } from "./identity-doc.js";
import { deriveKey, encapsulate } from "./kem.js";
import {
    fingerprintOf,
    generateKeySet,
    generateRecoveryKey,
    keySetFromSeeds,
    type RandomBytes,
    recoveryKeyFromSecret,
    type S2sKeySetV1,
    type S2sKeySetV2,
    type S2sRecoveryKeyV1,
    type S2sRecoveryKeyV2,
    secretKeysOf,
} from "./keys.js";
import { hybridSign } from "./sign.js";

// Test fixtures for the s2s primitives: randomness a test can name, so a key set, a nonce or an envelope id is the same
// on every run and a test can assert it by value. Never for anything that ships.

// SHA-256 in counter mode over the seed: the same bytes for the same seed, every run.
export const seededRandom = (seed: string): RandomBytes => {
    let counter = 0;
    return (length) => {
        const blocks: Uint8Array[] = [];
        for (let made = 0; made < length; made += 32) {
            blocks.push(sha256(concatBytes(utf8(seed), utf8(`:${counter++}`))));
        }
        return concatBytes(...blocks).slice(0, length);
    };
};

// A key set, or a recovery key, that is the same for the same name. A recovery key is hsig-root/1: making one is quick,
// signing with it takes seconds, so a suite signs with one once.
export const keySetFor = (name: string): S2sKeySetV2 => generateKeySet(seededRandom(`key set ${name}`));
export const recoveryKeyFor = (name: string): S2sRecoveryKeyV2 => generateRecoveryKey(seededRandom(`recovery ${name}`));

// An s2s/1 key set, or recovery key, as a sandbox made one before s2s/2 (this build makes none): what the read paths, the
// v1 to v2 vouch and recovery with an `isrs1.` secret are tested against.
export const keySetV1For = (name: string): S2sKeySetV1 => {
    const random = seededRandom(`key set v1 ${name}`);
    return keySetFromSeeds({
        ed25519: toBase64Url(random(32)),
        mldsa65: toBase64Url(random(32)),
        x25519: toBase64Url(random(32)),
        mlkem768: toBase64Url(random(64)),
    });
};
export const recoveryKeyV1For = (name: string): S2sRecoveryKeyV1 => {
    const made = recoveryKeyFromSecret(`${S2S_RECOVERY_SECRET_PREFIX}${toBase64Url(seededRandom(`recovery v1 ${name}`)(64))}`);
    if (made?.v !== 1) {
        throw new Error("s2s.testing: an isrs1 secret made no s2s/1 recovery key");
    }
    return made;
};

/**
 * An envelope as an s2s/1 daemon sealed one (X25519 and ML-KEM-768 into HKDF-SHA256, salted with the canonical header and
 * the key agreement, info `intentic-s2s/1`, signed Ed25519 and ML-DSA-65): this build seals none, so the tests of what it
 * still reads (an envelope kept at rest, one an old sender posts) make them here. Answers the body key beside it.
 */
export interface SealedV1 {
    readonly envelope: S2sEnvelopeV1;
    readonly key: Uint8Array;
}
export const sealEnvelopeV1 = (input: {
    readonly addressing: EnvelopeAddressing & { readonly id: string };
    readonly payload: S2sPayload;
    readonly sender: S2sKeySetV1;
    readonly recipient: S2sPublicKeys;
    readonly random: RandomBytes;
}): SealedV1 => {
    const { addressing, payload, sender, recipient, random } = input;
    const header: S2sEnvelopeHeaderV1 = {
        v: 1,
        id: addressing.id,
        from: addressing.from,
        fromFp: sender.fingerprint,
        to: addressing.to,
        toFp: fingerprintOf(recipient),
        kind: addressing.kind,
        hops: addressing.hops,
        sentAt: addressing.sentAt,
    };
    if (addressing.thread !== undefined) {
        header.thread = addressing.thread;
    }
    const agreement = encapsulate(recipient, random);
    const key = deriveKey(agreement.secret, sha256(canonicalBytes({ header, enc: agreement.enc })), S2S_INFO);
    const nonce = random(12);
    const body = gcm(key, nonce, canonicalBytes(header)).encrypt(utf8(JSON.stringify(payload)));
    const unsigned: Omit<S2sEnvelopeV1, "sig"> = { ...header, enc: { ...agreement.enc, nonce: toBase64Url(nonce) }, body: toBase64Url(body) };
    return { envelope: { ...unsigned, sig: hybridSign("envelope", canonicalBytes(unsigned), secretKeysOf(sender.secret)) }, key };
};

/**
 * An identity document as an s2s/1 daemon signed one, with the vouch an s2s/1 key set made for an s2s/1 successor when it
 * has one (`prevBy`): what a contact pinned before s2s/2, and what a chain of rotations from then carries.
 */
export const signIdentityV1 = (facts: IdentityFacts, keySet: S2sKeySetV1, prevBy?: { readonly keySet: S2sKeySetV1; readonly at: number }): SandboxIdentityV1 => {
    const unsigned: Omit<SandboxIdentityV1, "sig"> = {
        v: 1,
        sandbox: facts.sandbox,
        name: facts.name,
        host: facts.host,
        domains: [...new Set(facts.domains)].toSorted(),
        keys: keySet.public,
        fingerprint: keySet.fingerprint,
        protocols: [S2S_PROTOCOL_V1],
        issuedAt: facts.issuedAt,
    };
    if (facts.recovery !== undefined) {
        unsigned.recovery = facts.recovery;
    }
    if (prevBy !== undefined) {
        const claim = { by: "key", fingerprint: prevBy.keySet.fingerprint, keys: prevBy.keySet.public, at: prevBy.at } as const;
        const body = canonicalBytes({ sandbox: facts.sandbox, successor: keySet.fingerprint, by: claim.by, fingerprint: claim.fingerprint, at: claim.at });
        const prev: S2sIdentityPrev = { ...claim, sig: hybridSign("identity-prev", body, secretKeysOf(prevBy.keySet.secret)) };
        unsigned.prev = prev;
    }
    if (facts.attestations !== undefined && facts.attestations.length > 0) {
        unsigned.attestations = [...facts.attestations];
    }
    return { ...unsigned, sig: hybridSign("identity", canonicalBytes(unsigned), secretKeysOf(keySet.secret)) };
};
