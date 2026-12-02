// allow(crypto-primitives): verifies ATProto repository commits as the protocol fixes them (ECDSA over P-256); nothing of ours is signed with it
import { p256 } from "@noble/curves/nist.js";
// allow(crypto-primitives): verifies ATProto repository commits as the protocol fixes them (ECDSA over secp256k1); nothing of ours is signed with it
import { secp256k1 } from "@noble/curves/secp256k1.js";

/* AN ATPROTO SIGNING KEY, as a DID document publishes it: a multikey (`z` + base58btc of a multicodec prefix,
   secp256k1-pub 0xe7 0x01 or p256-pub 0x80 0x24, then the 33-byte compressed point), and the check a commit's signature
   must pass: ECDSA over SHA-256 of the bytes, a 64-byte compact signature, low-S only (ATProto rejects the malleable
   high-S twin of a valid signature). */

const BASE58 = `123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz`;
const MAX_BASE58 = 256;
const PREFIXES = { secp256k1: [0xe7, 0x01], p256: [0x80, 0x24] } as const;

export type AtprotoCurve = keyof typeof PREFIXES;
export interface AtprotoKey {
    readonly curve: AtprotoCurve;
    // The compressed public point, 33 bytes.
    readonly publicKey: Uint8Array;
}

const base58btcDecode = (text: string): Uint8Array => {
    if (text.length > MAX_BASE58) {
        throw new Error(`base58 value too long`);
    }
    let value = 0n;
    for (const char of text) {
        const digit = BASE58.indexOf(char);
        if (digit < 0) {
            throw new Error(`invalid base58 character`);
        }
        value = value * 58n + BigInt(digit);
    }
    const bytes: number[] = [];
    for (; value > 0n; value >>= 8n) {
        bytes.unshift(Number(value & 0xffn));
    }
    const zeros = text.length - text.replace(/^1+/u, ``).length;
    const out = new Uint8Array(zeros + bytes.length);
    out.set(bytes, zeros);
    return out;
};

const base58btcEncode = (bytes: Uint8Array): string => {
    let value = 0n;
    for (const byte of bytes) {
        value = (value << 8n) | BigInt(byte);
    }
    let text = ``;
    for (; value > 0n; value /= 58n) {
        text = BASE58[Number(value % 58n)] + text;
    }
    const zeros = bytes.findIndex((byte) => byte !== 0);
    return `1`.repeat(zeros < 0 ? bytes.length : zeros) + text;
};

const curveOf = (prefix: Uint8Array): AtprotoCurve | undefined => {
    for (const curve of [`secp256k1`, `p256`] as const) {
        if (PREFIXES[curve].every((byte, index) => prefix[index] === byte)) {
            return curve;
        }
    }
    return undefined;
};

// A DID document's `publicKeyMultibase` to the key it names; throws on any other encoding or curve.
export const decodeMultikey = (multibase: string): AtprotoKey => {
    if (!multibase.startsWith(`z`)) {
        throw new Error(`a multikey is base58btc (z…)`);
    }
    const bytes = base58btcDecode(multibase.slice(1));
    const curve = curveOf(bytes);
    if (curve === undefined || bytes.length !== 35) {
        throw new Error(`the key is neither a compressed secp256k1 nor a compressed P-256 key`);
    }
    return { curve, publicKey: bytes.slice(2) };
};

export const encodeMultikey = (key: AtprotoKey): string => `z${base58btcEncode(new Uint8Array([...PREFIXES[key.curve], ...key.publicKey]))}`;

// Whether `signature` (64 bytes, compact r‖s, low-S) is the key's ECDSA signature over SHA-256 of `message`.
export const verifyAtprotoSignature = (key: AtprotoKey, message: Uint8Array, signature: Uint8Array): boolean => {
    if (signature.length !== 64) {
        return false;
    }
    try {
        const curve = key.curve === `secp256k1` ? secp256k1 : p256;
        return curve.verify(signature, message, key.publicKey, { prehash: true, lowS: true, format: `compact` });
    // allow(silent-catch): a key that is no point on the curve throws in the library; it verifies nothing
    } catch {
        return false;
    }
};
