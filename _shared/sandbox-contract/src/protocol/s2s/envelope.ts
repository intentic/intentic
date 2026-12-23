import { gcm } from "@noble/ciphers/aes.js";
import { randomBytes } from "@noble/hashes/utils.js";
import { S2S_INFO_V2, type S2sAnySigningKeys, type S2sPublicKeysV2 } from "../../schemas/s2s-identity.js";
import {
    S2S_BODY_MAX_BYTES,
    type S2sEnvelope,
    type S2sEnvelopeHeader,
    type S2sEnvelopeHeaderV2,
    type S2sEnvelopeV2,
    type S2sPayload,
    S2sPayloadSchema,
} from "../../schemas/s2s-wire.js";
import { hkemDecapsulate, hkemEncapsulate, hkemEncFromBytes, hkemEncToBytes, hkemPublicFromBytes } from "../crypto/hkem.js";
import { AEAD_KEY_BYTES, AEAD_NONCE_BYTES } from "../crypto/suites.js";
import { canonicalBytes, fromBase64Url, fromUtf8, toBase64Url, utf8 } from "./canonical.js";
import { fingerprintOf, type RandomBytes, type S2sKeySet, type S2sKeySetV2, suiteKeysOf } from "./keys.js";
import { s2sSign, s2sVerify } from "./sign.js";

// THE ENVELOPE: a payload sealed to the receiver's key set and signed by the
// sender's. Under s2s/2 (2026-12-01) the body is the payload's JSON under AES-256-GCM, its key hkem/1's
// (protocol/crypto/hkem.ts) to the receiver's hkem key with the canonical header as its context and
// "intentic-s2s/2 envelope" as its info, so the key is bound to both encapsulations, the receiver's keys and the header;
// the canonical header is also the AEAD's associated data. The hsig/1 signature is over the canonical envelope without
// `sig`, so the header, `enc` and `body` all. The platform in between sees who talks to whom and when, never what.
//
// s2s/1's envelopes (X25519 and ML-KEM-768 into HKDF, salted with the header and the key agreement) are never sealed or
// opened afresh any more: one arriving is refused, naming the update its sender needs (`version`). One kept as it arrived
// still opens with the body key its first opening answered (openSealedBody), whatever key set it was sealed to.

// AES-256-GCM as an envelope's body is sealed: `encrypt` answers the ciphertext with its tag after it, `decrypt` takes that
// and throws when the tag does not verify.
export interface S2sBodyCipher {
    readonly encrypt: (plain: Uint8Array) => Uint8Array;
    readonly decrypt: (sealed: Uint8Array) => Uint8Array;
}
// How a body's cipher is made. Left out, it is written in JavaScript, which reads the same under every runtime; a program
// that has the platform's own hands that in, since a body carries a message's files whole and this seals a megabyte in some
// 30 ms, on the thread that serves everything else (the daemon's s2s/native-cipher.ts, 2026-12-23).
export type S2sBodyAead = (key: Uint8Array, nonce: Uint8Array, aad: Uint8Array) => S2sBodyCipher;

// The HKDF info an envelope's key is derived for.
const ENVELOPE_INFO = `${S2S_INFO_V2} envelope`;

// A UUIDv7 (RFC 9562): the time in milliseconds, then random bits, so ids sort by when they were made.
export const uuidv7 = (now: number, random: RandomBytes = randomBytes): string => {
    const bytes = random(16);
    let time = Math.max(0, Math.floor(now));
    for (let index = 5; index >= 0; index--) {
        bytes[index] = time % 256;
        time = Math.floor(time / 256);
    }
    bytes[6] = 0x70 | ((bytes[6] ?? 0) & 0x0f);
    bytes[8] = 0x80 | ((bytes[8] ?? 0) & 0x3f);
    const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};

// The header as the sender fills it; the seal adds `v`, the fingerprints, and an id when none is given.
export interface EnvelopeAddressing {
    readonly id?: string;
    readonly from: string;
    readonly to: string;
    readonly kind: S2sEnvelopeHeader["kind"];
    readonly thread?: string | undefined;
    readonly replyTo?: string | undefined;
    readonly as?: string | undefined;
    // The key the sender's follows (its document's `prev`), by which a contact pinned to that one still finds it.
    readonly follows?: string | undefined;
    readonly hops: number;
    readonly sentAt: number;
}

export interface SealInput {
    readonly addressing: EnvelopeAddressing;
    readonly payload: S2sPayload;
    // The sender's current key set, which signs: an s2s/2 one, the only kind anything is sealed under.
    readonly sender: S2sKeySetV2;
    // The receiver's public keys, as its last verified document has them: an s2s/2 document's.
    readonly recipient: S2sPublicKeysV2;
    readonly random?: RandomBytes;
    readonly aead?: S2sBodyAead;
}

const headerOf = (envelope: S2sEnvelope): S2sEnvelopeHeader => {
    const { enc: _enc, body: _body, sig: _sig, ...header } = envelope;
    return header;
};

const unsignedOf = (envelope: S2sEnvelope): Omit<S2sEnvelope, "sig"> => {
    const { sig: _sig, ...rest } = envelope;
    return rest;
};

const headerFor = (addressing: EnvelopeAddressing, sender: S2sKeySetV2, recipient: S2sPublicKeysV2, random: RandomBytes): S2sEnvelopeHeaderV2 => {
    const header: S2sEnvelopeHeaderV2 = {
        v: 2,
        id: addressing.id ?? uuidv7(addressing.sentAt, random),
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
    if (addressing.replyTo !== undefined) {
        header.replyTo = addressing.replyTo;
    }
    if (addressing.as !== undefined) {
        header.as = addressing.as;
    }
    if (addressing.follows !== undefined) {
        header.follows = addressing.follows;
    }
    return header;
};

// Seals and signs one payload. Seal at each attempt, so a receiver that rotated between attempts still gets one it can
// open. Throws when the payload is not its header's kind, or seals past the body cap.
export const sealEnvelope = ({ addressing, payload, sender, recipient, random = randomBytes, aead = gcm }: SealInput): S2sEnvelopeV2 => {
    if (payload.kind !== addressing.kind) {
        throw new Error(`s2s envelope: a ${payload.kind} payload under a ${addressing.kind} header`);
    }
    const to = hkemPublicFromBytes(fromBase64Url(recipient.hkem) ?? new Uint8Array());
    if (to === undefined) {
        throw new Error("s2s envelope: the receiver's hkem/1 key is not 1600 bytes of base64url");
    }
    const header = headerFor(addressing, sender, recipient, random);
    const aad = canonicalBytes(header);
    const agreement = hkemEncapsulate(to, aad, ENVELOPE_INFO, random);
    const nonce = random(AEAD_NONCE_BYTES);
    const sealed = aead(agreement.key, nonce, aad).encrypt(utf8(JSON.stringify(payload)));
    if (sealed.length > S2S_BODY_MAX_BYTES) {
        throw new Error(`s2s envelope: the body seals to ${sealed.length} bytes, past the ${S2S_BODY_MAX_BYTES} cap`);
    }
    const unsigned: Omit<S2sEnvelopeV2, "sig"> = {
        ...header,
        enc: { hkem: toBase64Url(hkemEncToBytes(agreement.enc)), nonce: toBase64Url(nonce) },
        body: toBase64Url(sealed),
    };
    return { ...unsigned, sig: s2sSign("envelope", canonicalBytes(unsigned), sender) };
};

// Whether the sender's keys signed this envelope as it stands: every header field, `enc` and `body`. Either version's,
// under keys of its own version; whether a version is still taken is the caller's to say (openEnvelope refuses s2s/1).
export const verifyEnvelope = (envelope: S2sEnvelope, sender: S2sAnySigningKeys): boolean =>
    s2sVerify("envelope", canonicalBytes(unsignedOf(envelope)), envelope.sig, sender);

// `version`: it is an s2s/1 envelope, which is opened only as it was kept (openSealedBody). `signature`: the sender's keys
// did not sign it. `recipient`: none of the key sets offered is the one it was sealed to. `decrypt`: it does not open
// under that key set (tampered, or sealed to another). `malformed`: it opens, but to no payload of its header's kind.
export type OpenRefusal = "version" | "signature" | "recipient" | "decrypt" | "malformed";
export type Opened =
    | {
          readonly ok: true;
          readonly header: S2sEnvelopeHeader;
          readonly payload: S2sPayload;
          // The AES-256-GCM key its body opened under, 32 bytes: what a receiver keeps (wrapped) to open the envelope again
          // as it arrived, after its own key set has rotated away (openSealedBody).
          readonly key: Uint8Array;
      }
    | { readonly ok: false; readonly reason: OpenRefusal };

export interface OpenInput {
    // The pinned sender's public signing keys.
    readonly sender: S2sAnySigningKeys;
    // Every key set this sandbox can open with: its current one and the kept previous ones.
    readonly keys: readonly S2sKeySet[];
    readonly aead?: S2sBodyAead;
}

// The body opened under its own key: the canonical header is the associated data, so a body moved under another header
// does not open.
const openBody = (envelope: S2sEnvelope, key: Uint8Array, aead: S2sBodyAead): Uint8Array | undefined => {
    const nonce = fromBase64Url(envelope.enc.nonce);
    const body = fromBase64Url(envelope.body);
    if (nonce?.length !== AEAD_NONCE_BYTES || body === undefined || key.length !== AEAD_KEY_BYTES) {
        return undefined;
    }
    try {
        return aead(key, nonce, canonicalBytes(headerOf(envelope))).decrypt(body);
    } catch {
        // allow(silent-catch): a tag that does not verify is what a tampered or misaddressed body looks like.
        return undefined;
    }
};

const decrypt = (envelope: S2sEnvelopeV2, keySet: S2sKeySetV2, aead: S2sBodyAead): { readonly plain: Uint8Array; readonly key: Uint8Array } | undefined => {
    const enc = hkemEncFromBytes(fromBase64Url(envelope.enc.hkem) ?? new Uint8Array());
    const key = enc === undefined ? undefined : hkemDecapsulate(enc, suiteKeysOf(keySet.secret).kem, canonicalBytes(headerOf(envelope)), ENVELOPE_INFO);
    const plain = key === undefined ? undefined : openBody(envelope, key, aead);
    return plain === undefined || key === undefined ? undefined : { plain, key };
};

const payloadOf = (plain: Uint8Array, kind: string): S2sPayload | undefined => {
    try {
        const parsed = S2sPayloadSchema.safeParse(JSON.parse(fromUtf8(plain)));
        return parsed.success && parsed.data.kind === kind ? parsed.data : undefined;
    } catch {
        // allow(silent-catch): a body that is not UTF-8 JSON is no payload, which the caller refuses as malformed.
        return undefined;
    }
};

// The payload, opened with the key set the envelope names (`toFp`) and checked to be its header's kind; nothing verified.
const opened = (envelope: S2sEnvelope, keys: readonly S2sKeySet[], aead: S2sBodyAead): Opened => {
    if (envelope.v !== 2) {
        return { ok: false, reason: "version" };
    }
    const keySet = keys.find((candidate): candidate is S2sKeySetV2 => candidate.v === 2 && candidate.fingerprint === envelope.toFp);
    if (keySet === undefined) {
        return { ok: false, reason: "recipient" };
    }
    const opening = decrypt(envelope, keySet, aead);
    if (opening === undefined) {
        return { ok: false, reason: "decrypt" };
    }
    const payload = payloadOf(opening.plain, envelope.kind);
    return payload === undefined ? { ok: false, reason: "malformed" } : { ok: true, header: headerOf(envelope), payload, key: opening.key };
};

// Verifies, then opens with the key set the envelope names (`toFp`), checking the payload is its header's kind.
export const openEnvelope = (envelope: S2sEnvelope, { sender, keys, aead = gcm }: OpenInput): Opened => {
    if (envelope.v !== 2) {
        return { ok: false, reason: "version" };
    }
    return verifyEnvelope(envelope, sender) ? opened(envelope, keys, aead) : { ok: false, reason: "signature" };
};

/**
 * Opens an envelope whose sender's keys ride inside its own body (a stranger's `contact.request`, which embeds its
 * document), then verifies it against the keys `signer` reads off the payload: undefined there, or a signature those keys
 * did not make, is `signature`. What a request proves this way is only that it vouches for itself; whether its address
 * serves that key is the receiver's next check.
 */
export const openSelfSigned = (
    envelope: S2sEnvelope,
    keys: readonly S2sKeySet[],
    signer: (payload: S2sPayload) => S2sAnySigningKeys | undefined,
    aead: S2sBodyAead = gcm,
): Opened => {
    const open = opened(envelope, keys, aead);
    if (!open.ok) {
        return open;
    }
    const signing = signer(open.payload);
    return signing !== undefined && verifyEnvelope(envelope, signing) ? open : { ok: false, reason: "signature" };
};

/**
 * The payload of an envelope kept as it arrived, opened again with the body key its first opening answered (Opened `key`):
 * no key set and no signature, since both were checked when it arrived. Either version's: s2s/1's body was AES-256-GCM
 * under the canonical header too. Undefined when the key does not open it or it opens to no payload of its header's kind.
 */
export const openSealedBody = (envelope: S2sEnvelope, key: Uint8Array, aead: S2sBodyAead = gcm): S2sPayload | undefined => {
    const plain = openBody(envelope, key, aead);
    return plain === undefined ? undefined : payloadOf(plain, envelope.kind);
};
