import {
    S2S_PROTOCOL,
    S2S_PROTOCOL_V1,
    type S2sAttestation,
    type S2sIdentityPrevV2,
    type SandboxIdentity,
    type SandboxIdentityV1,
    type SandboxIdentityV2,
} from "../../schemas/s2s-identity.js";
import { canonicalBytes } from "./canonical.js";
import { fingerprintOf, recoveryFingerprintOf, type S2sKeySet, type S2sKeySetV2, type S2sRecoveryKey, secretKeysOf } from "./keys.js";
import { hybridSign, hybridVerify, rootSign, rootVerify, s2sSign, s2sVerify } from "./sign.js";

// THE IDENTITY DOCUMENT (schemas/s2s-identity.ts SandboxIdentitySchema): made and signed by its own key set, carrying
// in `prev` the previous key set's (or the recovery key's) vouch for it when the key changed. And what a contact
// concludes when the document a sandbox now serves is not the one it pinned: the rotation table
// (`classifyIdentityChange` below) as one pure function.
//
// This build signs s2s/2 documents only (2026-12-01): hsig/1 keys and signature, `protocols: ["s2s/2"]`. It still
// verifies an s2s/1 one (a contact pinned before keeps it until the sandbox serves a newer one), and an s2s/2 document's
// `prev` may be an s2s/1 vouch: an s2s/1 key set's for the s2s/2 key set that followed it, or an s2s/1 recovery key's.

// What a document says of its sandbox, besides its keys.
export interface IdentityFacts {
    readonly sandbox: string;
    readonly name: string;
    readonly host: string;
    readonly domains: readonly string[];
    readonly recovery?: string | undefined;
    readonly issuedAt: number;
    // What other sandboxes signed about it, as it publishes them (attestation.ts); none leaves the field out, so a sandbox
    // with no attestations signs the very document it signed before they existed.
    readonly attestations?: readonly S2sAttestation[] | undefined;
}

// Who vouches for a new key set: the one before it (of either version), or the recovery key (of either version).
export type PrevSigner = { readonly by: "key"; readonly keySet: S2sKeySet } | { readonly by: "recovery"; readonly recovery: S2sRecoveryKey };

type PrevClaim = Pick<S2sIdentityPrevV2, "by" | "fingerprint" | "at">;

// What a vouch signs: the sandbox, its new key set's fingerprint, and who vouches when.
const vouchBody = (sandbox: string, successor: string, prev: PrevClaim) =>
    canonicalBytes({ sandbox, successor, by: prev.by, fingerprint: prev.fingerprint, at: prev.at });

// The vouch a key set makes, signed as its own version signs: an s2s/1 key set's for its s2s/2 successor is the one thing
// still signed under s2s/1, so a contact that pinned it follows the sandbox onto s2s/2.
const keyVouch = (sandbox: string, successor: S2sKeySetV2, keySet: S2sKeySet, at: number): S2sIdentityPrevV2 => {
    if (keySet.v === 2) {
        const claim = { by: "key", fingerprint: keySet.fingerprint, keys: keySet.public, at } as const;
        return { ...claim, sig: s2sSign("identity-prev", vouchBody(sandbox, successor.fingerprint, claim), keySet) };
    }
    const claim = { by: "key", fingerprint: keySet.fingerprint, keys: keySet.public, at } as const;
    return { ...claim, sig: hybridSign("identity-prev", vouchBody(sandbox, successor.fingerprint, claim), secretKeysOf(keySet.secret)) };
};

// A recovery key's vouch: hsig-root/1 for one made from s2s/2 on (seconds of work, once per recovery), s2s/1's signature
// for one kept from before.
const recoveryVouch = (sandbox: string, successor: S2sKeySetV2, recovery: S2sRecoveryKey, at: number): S2sIdentityPrevV2 => {
    if (recovery.v === 2) {
        const claim = { by: "recovery", fingerprint: recovery.fingerprint, keys: recovery.public, at } as const;
        return { ...claim, sig: rootSign("identity-prev", vouchBody(sandbox, successor.fingerprint, claim), recovery.keys) };
    }
    const claim = { by: "recovery", fingerprint: recovery.fingerprint, keys: recovery.public, at } as const;
    return { ...claim, sig: hybridSign("identity-prev", vouchBody(sandbox, successor.fingerprint, claim), recovery) };
};

// The previous key set's, or the recovery key's, vouch that `successor` follows it for this sandbox: made once, when the
// key changes, and carried as the `prev` of every document the successor signs after.
export const vouchFor = (sandbox: string, successor: S2sKeySetV2, signer: PrevSigner, at: number): S2sIdentityPrevV2 =>
    signer.by === "key" ? keyVouch(sandbox, successor, signer.keySet, at) : recoveryVouch(sandbox, successor, signer.recovery, at);

// A document for these facts under this key set, signed by it, carrying the vouch for it when it has one.
export const signIdentity = (facts: IdentityFacts, keySet: S2sKeySetV2, prev?: S2sIdentityPrevV2): SandboxIdentityV2 => {
    const unsigned: Omit<SandboxIdentityV2, "sig"> = {
        v: 2,
        sandbox: facts.sandbox,
        name: facts.name,
        host: facts.host,
        domains: [...new Set(facts.domains)].toSorted(),
        keys: keySet.public,
        fingerprint: keySet.fingerprint,
        protocols: [S2S_PROTOCOL],
        issuedAt: facts.issuedAt,
    };
    if (facts.recovery !== undefined) {
        unsigned.recovery = facts.recovery;
    }
    if (prev !== undefined) {
        unsigned.prev = prev;
    }
    if (facts.attestations !== undefined && facts.attestations.length > 0) {
        unsigned.attestations = [...facts.attestations];
    }
    return { ...unsigned, sig: s2sSign("identity", canonicalBytes(unsigned), keySet) };
};

// The bytes `sig` is over: the document without it, `prev` included.
const selfBody = (doc: SandboxIdentity): Omit<SandboxIdentity, "sig"> => {
    const { sig: _sig, ...rest } = doc;
    return rest;
};

export type IdentityCheck = { readonly ok: true } | { readonly ok: false; readonly reason: string };

// Whether a vouch's signature verifies with the keys it names, each variant under its own suite.
const vouchVerifies = (body: Uint8Array, prev: S2sIdentityPrevV2): boolean => {
    if ("hsigRoot" in prev.keys) {
        return "hsigRoot" in prev.sig && rootVerify("identity-prev", body, prev.sig, prev.keys);
    }
    return "hsigRoot" in prev.sig ? false : s2sVerify("identity-prev", body, prev.sig, prev.keys);
};

const prevProblem = (doc: SandboxIdentity, prev: S2sIdentityPrevV2): string | undefined => {
    const fingerprint = prev.by === "key" ? fingerprintOf(prev.keys) : recoveryFingerprintOf(prev.keys);
    if (fingerprint !== prev.fingerprint) {
        return "its prev keys are not the ones prev's fingerprint names";
    }
    return vouchVerifies(vouchBody(doc.sandbox, doc.fingerprint, prev), prev) ? undefined : "its prev signature does not verify";
};

// An s2s/1 document's own checks, as s2s/1 made them: its fingerprint, its signature and its `prev`, all s2s/1's.
const v1Problem = (doc: SandboxIdentityV1): string | undefined => {
    if (fingerprintOf(doc.keys) !== doc.fingerprint) {
        return "its fingerprint is not over its keys";
    }
    if (!hybridVerify("identity", canonicalBytes(selfBody(doc)), doc.sig, doc.keys)) {
        return "its signature does not verify";
    }
    return doc.prev === undefined ? undefined : prevProblem(doc, doc.prev);
};

const v2Problem = (doc: SandboxIdentityV2): string | undefined => {
    if (fingerprintOf(doc.keys) !== doc.fingerprint) {
        return "its fingerprint is not over its keys";
    }
    if (!s2sVerify("identity", canonicalBytes(selfBody(doc)), doc.sig, doc.keys)) {
        return "its signature does not verify";
    }
    return doc.prev === undefined ? undefined : prevProblem(doc, doc.prev);
};

// Whether a document is what it says: its fingerprint is over its keys, its own signature verifies with them, and a
// `prev` it carries verifies with the keys it names. Says nothing about whether those are keys anyone trusts, nor whether
// its version is one this sandbox still talks to (protocolProblem).
export const verifyIdentity = (doc: SandboxIdentity): IdentityCheck => {
    const problem = doc.v === 2 ? v2Problem(doc) : v1Problem(doc);
    return problem === undefined ? { ok: true } : { ok: false, reason: problem };
};

/** Whether a kept vouch still verifies for this sandbox and key: it names both, so one made under another sandbox id does not. */
export const vouchStands = (sandbox: string, successor: string, prev: S2sIdentityPrevV2): boolean => vouchVerifies(vouchBody(sandbox, successor, prev), prev);

// The key set fingerprints a document stands for: its own, and the one its `prev` names when the previous key vouched.
export const keysOfDocument = (doc: Pick<SandboxIdentity, "fingerprint" | "prev">): readonly string[] =>
    doc.prev?.by === "key" ? [doc.fingerprint, doc.prev.fingerprint] : [doc.fingerprint];

// Whether the far daemon speaks this build's protocol (s2s/2), by its own document: an s2s/2 document listing it.
export const speaksS2s = (doc: Pick<SandboxIdentity, "v" | "protocols">): boolean => doc.v === 2 && doc.protocols.includes(S2S_PROTOCOL);

/**
 * Why this sandbox cannot talk to the one a verified document is about, in words a person acts on, or undefined when it
 * can: a sandbox still on s2s/1 is told apart from one that speaks neither, since an update is all it needs.
 */
export const protocolProblem = (doc: Pick<SandboxIdentity, "v" | "protocols" | "host">): string | undefined => {
    if (speaksS2s(doc)) {
        return undefined;
    }
    return doc.protocols.includes(S2S_PROTOCOL_V1)
        ? `${doc.host} speaks only ${S2S_PROTOCOL_V1}, which this sandbox no longer sends under: that sandbox needs an update before the two can talk`
        : `${doc.host} does not speak ${S2S_PROTOCOL}`;
};

// What a contact is pinned to: a key, and the recovery key that may vouch for the next one when it had one. Nothing of
// where the sandbox was reached: an address says where to look for a key, never whose it is (2026-12-22).
export interface PinnedIdentity {
    readonly fingerprint: string;
    readonly recovery?: string | undefined;
}

// How a verified document follows from a pinned key: it carries that key, or one whose `prev` that key (`rotated`) or the
// pinned recovery key (`recovered`) signed.
export type IdentityContinuity = "same-key" | "rotated" | "recovered";

/** How a document that verifies follows from a pinned key, or undefined when nothing in it ties the two together. */
export const identityContinuity = (pinned: PinnedIdentity, next: Pick<SandboxIdentity, "fingerprint" | "prev">): IdentityContinuity | undefined => {
    if (next.fingerprint === pinned.fingerprint) {
        return "same-key";
    }
    if (next.prev?.by === "key" && next.prev.fingerprint === pinned.fingerprint) {
        return "rotated";
    }
    if (next.prev?.by === "recovery" && pinned.recovery !== undefined && next.prev.fingerprint === pinned.recovery) {
        return "recovered";
    }
    return undefined;
};

// What a document now served means for a contact, wherever it was served. `unchanged`: the pinned key. `rotated`,
// `recovered`: a new key, proven, followed with that notice. `unproven`: another key and no proof, which only a person can
// take for the same sandbox. `invalid`: the document does not verify at all.
export type IdentityChange =
    | { readonly kind: "unchanged" | "rotated" | "recovered" | "unproven" }
    | { readonly kind: "invalid"; readonly reason: string };

// The rotation table: what a contact concludes from a document. Pure, and by keys alone. Until 2026-12-22 the address had
// a say: a document at another address than the contact's was a contact of its own, and a domain's TXT record vouched for a
// key with no other proof, so whoever held a contact's lapsed domain next held its grants too.
export const classifyIdentityChange = (pinned: PinnedIdentity, next: SandboxIdentity): IdentityChange => {
    const check = verifyIdentity(next);
    if (!check.ok) {
        return { kind: "invalid", reason: check.reason };
    }
    const continuity = identityContinuity(pinned, next);
    return { kind: continuity === "same-key" ? "unchanged" : (continuity ?? "unproven") };
};
