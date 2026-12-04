import { blake3 } from "@noble/hashes/blake3.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { CAMEO_BYTES, cameoOfBytes, drawCameo } from "./cameo.js";
import { ANIMALS, DESCRIPTORS, QUALIFIERS } from "./key-face-words.js";

/* WHO A KEY IS, AT A GLANCE: a face and a three-word name drawn from the key's hash. The name is drawn the way Atlas
   draws its identities (@app_/names), so a key wears the same name in both; the face is Intentic's own, a Cameo portrait
   (./cameo.ts) the hash picks. Two names claimed by one key wear one face. Pure and deterministic: nothing is fetched,
   no picture comes from the network. Shared here so the Network feed (a signer's key) and the editor's Messages (a
   sandbox's fingerprint) draw one sandbox with one face. */

// An Atlas key is hashed as Atlas hashes it (BLAKE3 of the base64-decoded key), a Nostr key as its 32 bytes, anything
// else (a DID, a fingerprint, a byline) as its UTF-8 text.
const HEX_KEY = /^[0-9a-f]{64}$/u;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/u;
const bytesOf = (value: string): Uint8Array => {
    if (HEX_KEY.test(value)) {
        return Uint8Array.from(value.match(/../gu) ?? [], (pair) => Number.parseInt(pair, 16));
    }
    // A Falcon-1024 key is about 2400 characters of base64; a short base64-looking word ("Lobsters") is a word.
    if (value.length >= 44 && value.length % 4 === 0 && BASE64.test(value)) {
        return Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
    }
    return utf8ToBytes(value);
};

/** The hex hash a face and a name are drawn from. */
export const identityHash = (value: string): string => bytesToHex(blake3(bytesOf(value)));

// The hash's bytes read from its end, as Atlas reads them: the last byte first.
const tailBytes = (hex: string, count: number, offset = 0): number[] =>
    Array.from({ length: count }, (_, index) => {
        const from = hex.length - (offset + index + 1) * 2;
        return Number.parseInt(hex.slice(from, from + 2), 16) || 0;
    });

const pick = <T>(from: readonly T[], at: number, otherwise: T): T => from[at % from.length] ?? otherwise;

/** "Utterly brave otter": three words from the hash's last six bytes, two bytes each. */
export const nameOfHash = (hex: string): string => {
    const bytes = tailBytes(hex, 6);
    const word = (from: readonly string[], at: number): string => pick(from, ((bytes[at] ?? 0) << 8) | (bytes[at + 1] ?? 0), ``);
    const name = `${word(QUALIFIERS, 0)} ${word(DESCRIPTORS, 2)} ${word(ANIMALS, 4)}`;
    return `${name.charAt(0).toUpperCase()}${name.slice(1)}`;
};

// The face's bytes sit past the name's six and one spare, so the face and the name vary apart.
const FACE_OFFSET = 7;
const drawn = new Map<string, string>();

/** The face for a hash, drawn by Cameo (./cameo.ts) as an inline SVG picture (nothing is fetched), drawn once per hash. */
export const faceOfHash = (hex: string): string => {
    const kept = drawn.get(hex);
    if (kept !== undefined) {
        return kept;
    }
    const picture = `data:image/svg+xml;utf8,${encodeURIComponent(drawCameo(cameoOfBytes(tailBytes(hex, CAMEO_BYTES, FACE_OFFSET))))}`;
    drawn.set(hex, picture);
    return picture;
};
