import { randomBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import {
    hsigKeyPairFromSeed,
    hsigPublicFromBytes,
    hsigPublicToBytes,
    hsigSeedBytes,
    hsigSign,
    hsigSignedBytes,
    hsigSigFromBytes,
    hsigSigToBytes,
    hsigVerify,
    type HsigSignature,
} from "./hsig.js";
import { HSIG_PUBLIC_BYTES, HSIG_SIG_BYTES } from "./suites.js";

const keys = hsigKeyPairFromSeed("hsig/1", randomBytes(hsigSeedBytes("hsig/1")));
const other = hsigKeyPairFromSeed("hsig/1", randomBytes(hsigSeedBytes("hsig/1")));
const message = utf8ToBytes("the bytes that matter");
const sig = hsigSign("grant", message, keys);

const flipped = (bytes: Uint8Array, at: number): Uint8Array => {
    const copy = bytes.slice();
    copy[at] = (copy[at] ?? 0) ^ 0x01;
    return copy;
};

describe("an hsig/1 signature", () => {
    it("verifies with the signer's key over the same domain and bytes", () => {
        expect(hsigVerify("hsig/1", "grant", message, sig, keys.public)).toBe(true);
    });

    it("binds the domain, so a grant's signature is no ticket's", () => {
        expect(hsigVerify("hsig/1", "ticket", message, sig, keys.public)).toBe(false);
        expect(hsigSignedBytes("ticket", utf8ToBytes("x"))).toEqual(utf8ToBytes("intentic-sig/1 ticket\nx"));
    });

    it("refuses a domain that could run into the message", () => {
        expect(() => hsigSignedBytes("grant\nforged", message)).toThrow('intentic-sig/1: "grant\nforged" is not a signature domain');
        expect(() => hsigSignedBytes("Grant", message)).toThrow('intentic-sig/1: "Grant" is not a signature domain');
    });

    it("verifies on neither half alone: the other half from another signer fails it", () => {
        const theirs = hsigSign("grant", message, other);
        expect(hsigVerify("hsig/1", "grant", message, { ed25519: sig.ed25519, pq: theirs.pq }, keys.public)).toBe(false);
        expect(hsigVerify("hsig/1", "grant", message, { ed25519: theirs.ed25519, pq: sig.pq }, keys.public)).toBe(false);
        expect(hsigVerify("hsig/1", "grant", message, sig, { ed25519: keys.public.ed25519, pq: other.public.pq })).toBe(false);
        expect(hsigVerify("hsig/1", "grant", message, sig, { ed25519: other.public.ed25519, pq: keys.public.pq })).toBe(false);
    });

    it("fails on any changed byte of the message or of either half", () => {
        expect(hsigVerify("hsig/1", "grant", flipped(message, 0), sig, keys.public)).toBe(false);
        expect(hsigVerify("hsig/1", "grant", message, { ...sig, ed25519: flipped(sig.ed25519, 10) }, keys.public)).toBe(false);
        expect(hsigVerify("hsig/1", "grant", message, { ...sig, pq: flipped(sig.pq, 4000) }, keys.public)).toBe(false);
    });

    it("refuses a key of small order, under which anyone could sign", () => {
        // As a key the identity, as a signature R the identity and S zero.
        const written = (length: number): Uint8Array => Uint8Array.from({ length }, (_, at) => (at === 0 ? 1 : 0));
        expect(hsigVerify("hsig/1", "grant", message, { ...sig, ed25519: written(64) }, { ...keys.public, ed25519: written(32) })).toBe(false);
    });

    it("is false, never a throw, for a domain that is none", () => {
        expect(hsigVerify("hsig/1", "Grant", message, sig, keys.public)).toBe(false);
    });

    it("is false, never a throw, for halves of the wrong length", () => {
        const short: HsigSignature = { ed25519: sig.ed25519, pq: sig.pq.slice(1) };
        expect(hsigVerify("hsig/1", "grant", message, short, keys.public)).toBe(false);
        expect(hsigVerify("hsig/1", "grant", message, sig, { ed25519: keys.public.ed25519.slice(1), pq: keys.public.pq })).toBe(false);
    });

    it("round-trips its key and signature as fixed-length concatenations", () => {
        expect(hsigPublicToBytes(keys.public).length).toBe(HSIG_PUBLIC_BYTES);
        expect(hsigSigToBytes(sig).length).toBe(HSIG_SIG_BYTES);
        expect(hsigPublicFromBytes("hsig/1", hsigPublicToBytes(keys.public))).toEqual(keys.public);
        expect(hsigSigFromBytes("hsig/1", hsigSigToBytes(sig))).toEqual(sig);
        expect(hsigSigFromBytes("hsig-root/1", hsigSigToBytes(sig))).toBeUndefined();
    });

    it("is hedged: two signatures over the same bytes differ, and both verify", () => {
        const again = hsigSign("grant", message, keys);
        expect(again.pq).not.toEqual(sig.pq);
        expect(hsigVerify("hsig/1", "grant", message, again, keys.public)).toBe(true);
    });

    it("refuses a seed of the wrong length", () => {
        expect(() => hsigKeyPairFromSeed("hsig/1", new Uint8Array(63))).toThrow("hsig/1: the seed is 63 bytes, not 64");
        expect(() => hsigKeyPairFromSeed("hsig-root/1", new Uint8Array(64))).toThrow("hsig-root/1: the seed is 64 bytes, not 128");
    });
});
