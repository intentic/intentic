import { utf8ToBytes } from "@noble/hashes/utils.js";
import {
    hkemDecapsulate,
    hkemEncapsulate,
    hkemEncFromBytes,
    hkemEncToBytes,
    hkemKeyPairFromSeed,
    hkemOpen,
    hkemPublicFromBytes,
    hkemPublicToBytes,
    hkemSeal,
    hkemSeed,
} from "./hkem.js";
import { HKEM_ENC_BYTES, HKEM_PUBLIC_BYTES } from "./suites.js";

const keys = hkemKeyPairFromSeed(hkemSeed());
const other = hkemKeyPairFromSeed(hkemSeed());
const context = utf8ToBytes("capture\u0000Pixel 8\u00001700000000000");
const info = "intentic-test/v1";
const plaintext = utf8ToBytes("hunter2-long-enough");

// The bytes with one bit of one byte flipped.
const flipped = (bytes: Uint8Array, at: number): Uint8Array => {
    const copy = bytes.slice();
    copy[at] = (copy[at] ?? 0) ^ 0x01;
    return copy;
};

describe("hkem/1 key agreement", () => {
    it("derives the same 32-byte key on both sides", () => {
        const { enc, key } = hkemEncapsulate(keys.public, context, info);
        expect(key.length).toBe(32);
        expect(hkemDecapsulate(enc, keys, context, info)).toEqual(key);
    });

    it("derives another key for another context, info or receiver", () => {
        const { enc, key } = hkemEncapsulate(keys.public, context, info);
        expect(hkemDecapsulate(enc, keys, utf8ToBytes("another"), info)).not.toEqual(key);
        expect(hkemDecapsulate(enc, keys, context, "intentic-test/v2")).not.toEqual(key);
        expect(hkemDecapsulate(enc, other, context, info)).not.toEqual(key);
    });

    it("binds both halves: a changed X25519 or ML-KEM ciphertext gives another key", () => {
        const { enc, key } = hkemEncapsulate(keys.public, context, info);
        expect(hkemDecapsulate({ ...enc, mlkem1024: flipped(enc.mlkem1024, 7) }, keys, context, info)).not.toEqual(key);
        expect(hkemDecapsulate({ ...enc, x25519: flipped(enc.x25519, 3) }, keys, context, info)).not.toEqual(key);
    });

    it("refuses a malformed encapsulation and a low-order X25519 point", () => {
        const { enc } = hkemEncapsulate(keys.public, context, info);
        expect(hkemDecapsulate({ ...enc, x25519: enc.x25519.slice(1) }, keys, context, info)).toBeUndefined();
        expect(hkemDecapsulate({ ...enc, mlkem1024: enc.mlkem1024.slice(1) }, keys, context, info)).toBeUndefined();
        expect(hkemDecapsulate({ ...enc, x25519: new Uint8Array(32) }, keys, context, info)).toBeUndefined();
    });

    it("throws on a receiver key of the wrong length rather than encrypting to it", () => {
        expect(() => hkemEncapsulate({ ...keys.public, mlkem1024: keys.public.mlkem1024.slice(1) }, context, info)).toThrow(
            "hkem/1: the ML-KEM key is 1567 bytes, not 1568",
        );
        expect(() => hkemKeyPairFromSeed(new Uint8Array(95))).toThrow("hkem/1: the seed is 95 bytes, not 96");
    });

    it("derives the same key pair from the same seed", () => {
        const seed = hkemSeed();
        expect(hkemPublicToBytes(hkemKeyPairFromSeed(seed).public)).toEqual(hkemPublicToBytes(hkemKeyPairFromSeed(seed).public));
    });
});

describe("hkem/1 sealing", () => {
    it("opens for its receiver, context and info", () => {
        const sealed = hkemSeal(keys.public, plaintext, context, info);
        expect(hkemOpen(sealed, keys, context, info)).toEqual(plaintext);
        expect(sealed.ciphertext.length).toBe(plaintext.length + 16);
    });

    it("opens for nobody else and under no other context or info", () => {
        const sealed = hkemSeal(keys.public, plaintext, context, info);
        expect(hkemOpen(sealed, other, context, info)).toBeUndefined();
        expect(hkemOpen(sealed, keys, utf8ToBytes("phone\u0000x"), info)).toBeUndefined();
        expect(hkemOpen(sealed, keys, context, "intentic-test/v2")).toBeUndefined();
    });

    it("refuses any changed byte of the ciphertext, the nonce or the agreement", () => {
        const sealed = hkemSeal(keys.public, plaintext, context, info);
        expect(hkemOpen({ ...sealed, ciphertext: flipped(sealed.ciphertext, 0) }, keys, context, info)).toBeUndefined();
        expect(hkemOpen({ ...sealed, nonce: flipped(sealed.nonce, 11) }, keys, context, info)).toBeUndefined();
        expect(hkemOpen({ ...sealed, enc: { ...sealed.enc, mlkem1024: flipped(sealed.enc.mlkem1024, 1500) } }, keys, context, info)).toBeUndefined();
        expect(hkemOpen({ ...sealed, nonce: sealed.nonce.slice(1) }, keys, context, info)).toBeUndefined();
    });

    it("seals the same plaintext differently each time", () => {
        expect(hkemSeal(keys.public, plaintext, context, info).ciphertext).not.toEqual(hkemSeal(keys.public, plaintext, context, info).ciphertext);
    });
});

describe("hkem/1 wire bytes", () => {
    it("round-trips a public key and an encapsulation as fixed-length concatenations", () => {
        const bytes = hkemPublicToBytes(keys.public);
        expect(bytes.length).toBe(HKEM_PUBLIC_BYTES);
        expect(hkemPublicFromBytes(bytes)).toEqual(keys.public);
        const { enc } = hkemEncapsulate(keys.public, context, info);
        expect(hkemEncToBytes(enc).length).toBe(HKEM_ENC_BYTES);
        expect(hkemEncFromBytes(hkemEncToBytes(enc))).toEqual(enc);
    });

    it("copies out of a Node Buffer rather than viewing it, so a reused pool cannot change a key read from it", () => {
        const wire = Buffer.from(hkemPublicToBytes(keys.public));
        const read = hkemPublicFromBytes(wire);
        wire.fill(0);
        expect(read?.x25519).toEqual(keys.public.x25519);
        expect(read?.mlkem1024).toEqual(keys.public.mlkem1024);
    });

    it("reads no key or encapsulation from bytes of the wrong length", () => {
        expect(hkemPublicFromBytes(new Uint8Array(HKEM_PUBLIC_BYTES - 1))).toBeUndefined();
        expect(hkemEncFromBytes(new Uint8Array(HKEM_ENC_BYTES + 1))).toBeUndefined();
    });
});
