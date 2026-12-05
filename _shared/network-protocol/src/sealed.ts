import { gcm } from "@noble/ciphers/aes.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { randomBytes } from "@noble/hashes/utils.js";
import { z } from "zod";
import { canonicalBytes, concatBytes, fromBase64, fromBase64Url, toBase64, toHex, utf8 } from "./bytes.js";
import { type KeyLogState, keysInForce } from "./key-log.js";
import { parseRecordKey, recordKey } from "./record-key.js";
import { checkRecord, isConsensusTier, type NetworkRecord, RecordSchema } from "./records.js";
import { fail, pass, type Verdict } from "./verdict.js";

/* A SEALED RECORD: a record only its recipients can read, carried in an envelope that any holder relays, mirrors and
   stores, none of which can open it (Atlas's encrypted envelope, kept, and made multi-recipient).

   KEM-DEM. A fresh 32-byte content key encrypts the record's canonical JSON under AES-256-GCM. For each recipient the
   host's KEM (hkem/1: X25519 and ML-KEM-1024 together) makes a one-time key, which wraps the content key. Both the body
   and every wrap are bound to the context `{ protocol, author, key }` (the author id and the record key), so a sealed
   record copied into another author's envelope, or to another key, does not open. An author is reached through every
   device key in force that names an hkem/1 key (`recipientsOf`).

   Who it is for may be hidden. A recipient slot may carry `to`, a hint derived from the recipient's public key, so the
   recipient finds its slot at once. Anyone who holds that public key can compute the hint too, so a sender who must
   not reveal the recipient leaves it out and the recipient tries the slots without one. The type may be hidden as
   well: under the key `Sealed/<rkey>` nobody but a recipient learns what the record is. Under any other key the type
   is public and the opened record must be of it.

   What stays public either way: that the author wrote something, when, how large, and to how many. Sealed envelopes are
   counted on their own lane, so the public count never shows them. Traffic that must hide even that goes on the direct
   plane (the README).

   The KEM is the host's (`SealKem`, `OpenKem`): this package never holds a private key nor a curve. */

export const SEAL_SUITE = "hkem/1";
export const SEALED_TYPE = "Sealed";
// Past this many recipients, seal a group key to the members once and seal records to the group (the README).
export const RECIPIENTS_MAX = 64;
const SEAL_INFO = "intentic-network/3 seal";
const HINT_LABEL = "intentic-network/3 recipient\u0000";
const KEY_BYTES = 32;
const NONCE_BYTES = 12;
// Each wrapping key is used once, for one 32-byte content key, so its nonce may be fixed.
const WRAP_NONCE = new Uint8Array(NONCE_BYTES);

const Base64 = (max: number) => z.string().max(max).regex(/^[A-Za-z0-9+/]*={0,2}$/u);

export const SealedSchema = z.object({
    suite: z.literal(SEAL_SUITE),
    recipients: z
        .array(
            z.object({
                to: z.string().regex(/^[0-9a-f]{32}$/u).optional().describe("A hint naming the recipient's key; absent to hide who it is for."),
                enc: Base64(4096).describe("The KEM's encapsulation to the recipient."),
                wrap: Base64(128).describe("The content key, encrypted under the key that encapsulation agreed."),
            }),
        )
        .min(1)
        .max(RECIPIENTS_MAX),
    nonce: Base64(24),
    body: Base64(96 * 1024).describe("The record's canonical JSON under AES-256-GCM, its tag at the end."),
});
export type Sealed = z.infer<typeof SealedSchema>;

// The host's KEM, seen from the sender: a one-time key agreed with the holder of `publicKey`, and what to send for it.
export type SealKem = (publicKey: Uint8Array, context: Uint8Array, info: string) => { readonly enc: Uint8Array; readonly key: Uint8Array };
// The host's KEM, seen from a recipient: the key an encapsulation agrees for the recipient's own key pair, if any.
export type OpenKem = (enc: Uint8Array, context: Uint8Array, info: string) => Uint8Array | undefined;

export interface SealRecipient {
    readonly publicKey: Uint8Array;
    // Leave out the hint, so the slot does not say who it is for.
    readonly hidden?: boolean;
}

// What a sealed record is bound to: this protocol, the author whose envelope carries it, and the record key it sits at.
const contextOf = (author: string, key: string): Uint8Array => canonicalBytes({ protocol: "intentic-network/3", author, key });

// The recipients that reach an author: each of its device keys in force that names an hkem/1 key, hint hidden or not.
export const recipientsOf = (state: KeyLogState, hidden = false): readonly SealRecipient[] =>
    keysInForce(state).flatMap((record) => {
        const publicKey = record.key.hkem === undefined ? undefined : fromBase64Url(record.key.hkem);
        return publicKey === undefined ? [] : [{ publicKey, hidden }];
    });

// The hint a recipient's slot carries: 128 bits of SHA-256 over a label and the recipient's public key.
export const recipientHint = (publicKey: Uint8Array): string => toHex(sha256(concatBytes(utf8(HINT_LABEL), publicKey))).slice(0, 32);

export const sealRecord = (input: {
    readonly record: NetworkRecord;
    readonly author: string;
    readonly key: string;
    readonly recipients: readonly SealRecipient[];
    readonly kem: SealKem;
    readonly random?: (length: number) => Uint8Array;
}): Sealed => {
    const random = input.random ?? randomBytes;
    if (isConsensusTier(input.record)) {
        throw new RangeError("a consensus-tier record is never sealed: the ledger must read it");
    }
    if (input.recipients.length === 0 || input.recipients.length > RECIPIENTS_MAX) {
        throw new RangeError(`a sealed record has 1 to ${RECIPIENTS_MAX} recipients`);
    }
    const context = contextOf(input.author, input.key);
    const contentKey = random(KEY_BYTES);
    const nonce = random(NONCE_BYTES);
    const body = gcm(contentKey, nonce, context).encrypt(canonicalBytes(input.record));
    const recipients = input.recipients.map((recipient) => {
        const { enc, key } = input.kem(recipient.publicKey, context, SEAL_INFO);
        const slot = { enc: toBase64(enc), wrap: toBase64(gcm(key, WRAP_NONCE, context).encrypt(contentKey)) };
        return recipient.hidden === true ? slot : { to: recipientHint(recipient.publicKey), ...slot };
    });
    return { suite: SEAL_SUITE, recipients, nonce: toBase64(nonce), body: toBase64(body) };
};

const decrypt = (key: Uint8Array, nonce: Uint8Array, context: Uint8Array, ciphertext: Uint8Array): Uint8Array | undefined => {
    try {
        return gcm(key, nonce, context).decrypt(ciphertext);
    } catch {
        // allow(silent-catch): a wrong key, a wrong context or a changed byte fails the tag; that is the refusal.
        return undefined;
    }
};

// The record a sealed body holds, or undefined: a sender may have sealed anything, and only a recipient finds out.
const recordIn = (plaintext: Uint8Array): NetworkRecord | undefined => {
    let json: z.infer<ReturnType<typeof z.json>>;
    try {
        json = z.json().parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(plaintext)));
    } catch {
        // allow(silent-catch): bytes that are not UTF-8 JSON are no record; the caller refuses them as such.
        return undefined;
    }
    return RecordSchema.safeParse(json).data;
};

// The content key from the first slot this recipient can open: its own hinted slot first, then every slot without a hint.
const contentKeyOf = (sealed: Sealed, context: Uint8Array, open: OpenKem, publicKey: Uint8Array | undefined): Uint8Array | undefined => {
    const hint = publicKey === undefined ? undefined : recipientHint(publicKey);
    const slots = [...sealed.recipients.filter((slot) => slot.to !== undefined && slot.to === hint), ...sealed.recipients.filter((slot) => slot.to === undefined)];
    for (const slot of slots) {
        const enc = fromBase64(slot.enc);
        const wrap = fromBase64(slot.wrap);
        const key = enc === undefined ? undefined : open(enc, context, SEAL_INFO);
        const contentKey = key === undefined || wrap === undefined ? undefined : decrypt(key, WRAP_NONCE, context, wrap);
        if (contentKey?.length === KEY_BYTES) {
            return contentKey;
        }
    }
    return undefined;
};

// The key the opened record is checked at: the entry's own, or, under `Sealed/<rkey>`, the record's type at that rkey.
const keyFor = (key: string, record: NetworkRecord): string => {
    const parsed = parseRecordKey(key);
    return parsed?.type === SEALED_TYPE ? recordKey(record["@type"], parsed.rkey) : key;
};

// The record inside, for a recipient holding the key pair `open` stands for (and its public key, to find its hinted
// slot), checked against the key it sits at as any record is.
export const openSealed = (input: {
    readonly sealed: Sealed;
    readonly author: string;
    readonly key: string;
    readonly open: OpenKem;
    readonly publicKey?: Uint8Array;
}): Verdict<NetworkRecord> => {
    const context = contextOf(input.author, input.key);
    const contentKey = contentKeyOf(input.sealed, context, input.open, input.publicKey);
    if (contentKey === undefined) {
        return fail("the record is not sealed to this key, or was changed");
    }
    const nonce = fromBase64(input.sealed.nonce);
    const body = fromBase64(input.sealed.body);
    const plaintext = nonce === undefined || body === undefined ? undefined : decrypt(contentKey, nonce, context, body);
    if (plaintext === undefined) {
        return fail("the sealed body does not open under its own key");
    }
    const record = recordIn(plaintext);
    if (record !== undefined && isConsensusTier(record)) {
        return fail("a consensus-tier record is never sealed");
    }
    return record === undefined ? fail("the sealed body is not a schema.org record") : checkRecord(keyFor(input.key, record), record);
};

// Whether a sealed record may sit at `key` before anyone opens it: any key but a singleton's or a target's rule is
// checked once it is open, since only its recipients see what it is.
export const checkSealedKey = (key: string): Verdict<string> => (parseRecordKey(key) === undefined ? fail(`${key} is not a record key`) : pass(key));
