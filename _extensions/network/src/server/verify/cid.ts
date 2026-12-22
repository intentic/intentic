import { sha256 } from "@noble/hashes/sha2.js";

/* CIDv1, as ATProto uses it: version 1, codec dag-cbor (0x71) or raw (0x55), a SHA-256 multihash (0x12, 32 bytes), and
   its string form, base32 lowercase multibase (`b…`). A block is only trusted once its bytes hash to the CID that named
   it. */

export const DAG_CBOR = 0x71;
export const RAW = 0x55;
const SHA2_256 = 0x12;
const DIGEST_LENGTH = 32;
const BASE32 = `abcdefghijklmnopqrstuvwxyz234567`;

export interface Cid {
    readonly codec: typeof DAG_CBOR | typeof RAW;
    readonly digest: Uint8Array;
    // The whole binary CID: version, codec, multihash.
    readonly bytes: Uint8Array;
}

export interface Varint {
    readonly value: number;
    // Where the next field starts.
    readonly next: number;
}

// An unsigned LEB128 varint (multiformats), in its shortest form, at most seven bytes so it stays a safe integer.
export const readVarint = (bytes: Uint8Array, offset: number): Varint => {
    let value = 0;
    for (let index = 0; index < 7; index++) {
        const byte = bytes[offset + index];
        if (byte === undefined) {
            throw new Error(`varint ends early`);
        }
        value += (byte & 0x7f) * 2 ** (7 * index);
        if ((byte & 0x80) === 0) {
            if (byte === 0 && index > 0) {
                throw new Error(`varint is not in its shortest form`);
            }
            return { value, next: offset + index + 1 };
        }
    }
    throw new Error(`varint too long`);
};

// How many bytes the CID at `offset` takes (a CAR section holds a CID, then the block): checked, not trusted.
export const cidLength = (bytes: Uint8Array, offset = 0): number => {
    const version = readVarint(bytes, offset);
    if (version.value !== 1) {
        throw new Error(version.value === 0x12 ? `CIDv0 is not used by ATProto` : `unsupported CID version ${version.value}`);
    }
    const codec = readVarint(bytes, version.next);
    if (codec.value !== DAG_CBOR && codec.value !== RAW) {
        throw new Error(`unsupported CID codec 0x${codec.value.toString(16)}`);
    }
    const hash = readVarint(bytes, codec.next);
    const length = readVarint(bytes, hash.next);
    if (hash.value !== SHA2_256 || length.value !== DIGEST_LENGTH) {
        throw new Error(`a CID's hash must be SHA-256`);
    }
    if (length.next + DIGEST_LENGTH > bytes.length) {
        throw new Error(`CID ends early`);
    }
    return length.next + DIGEST_LENGTH - offset;
};

export const parseCid = (bytes: Uint8Array): Cid => {
    if (cidLength(bytes) !== bytes.length) {
        throw new Error(`bytes left after the CID`);
    }
    return { codec: bytes[1] === RAW ? RAW : DAG_CBOR, digest: bytes.slice(bytes.length - DIGEST_LENGTH), bytes };
};

export const cidOf = (codec: typeof DAG_CBOR | typeof RAW, block: Uint8Array): Uint8Array => new Uint8Array([1, codec, SHA2_256, DIGEST_LENGTH, ...sha256(block)]);

export const sameBytes = (left: Uint8Array, right: Uint8Array): boolean => left.length === right.length && left.every((byte, index) => byte === right[index]);

// Whether a block's bytes are what its CID names.
export const blockMatches = (cid: Uint8Array, block: Uint8Array): boolean => sameBytes(parseCid(cid).digest, sha256(block));

export const cidString = (cid: Uint8Array): string => {
    let accumulator = 0;
    let bits = 0;
    let text = `b`;
    for (const byte of cid) {
        accumulator = ((accumulator << 8) | byte) & 0xffff;
        bits += 8;
        while (bits >= 5) {
            bits -= 5;
            text += BASE32[(accumulator >>> bits) & 31];
        }
    }
    if (bits > 0) {
        text += BASE32[(accumulator << (5 - bits)) & 31];
    }
    return text;
};

// A CID's base32 string back to its bytes, checked as a CID.
export const parseCidString = (text: string): Uint8Array => {
    if (!text.startsWith(`b`) || text.length > 128) {
        throw new Error(`expected a base32 CID (b…)`);
    }
    const bytes: number[] = [];
    let accumulator = 0;
    let bits = 0;
    for (const char of text.slice(1)) {
        const value = BASE32.indexOf(char);
        if (value < 0) {
            throw new Error(`invalid base32 character in CID`);
        }
        accumulator = ((accumulator << 5) | value) & 0xffff;
        bits += 5;
        if (bits >= 8) {
            bits -= 8;
            bytes.push((accumulator >>> bits) & 255);
        }
    }
    if ((accumulator & ((1 << bits) - 1)) !== 0) {
        throw new Error(`noncanonical base32 padding in CID`);
    }
    return parseCid(new Uint8Array(bytes)).bytes;
};
