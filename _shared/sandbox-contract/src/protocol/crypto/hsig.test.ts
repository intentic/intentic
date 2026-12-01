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
import { HSIG_PUBLIC_BYTES, HSIG_ROOT_PUBLIC_BYTES, HSIG_ROOT_SIG_BYTES, HSIG_SIG_BYTES } from "./suites.js";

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
        expect(sig.ed25519.length).toBe(64);
        expect(sig.pq.length).toBe(4627);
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

describe("an hsig-root/1 signature", () => {
    // One SLH-DSA-SHA2-256s signature takes seconds to make, so the suite makes one and checks it every way.
    const root = hsigKeyPairFromSeed("hsig-root/1", randomBytes(hsigSeedBytes("hsig-root/1")));
    const rootSig = hsigSign("release", message, root);

    it("verifies with SLH-DSA-SHA2-256s beside Ed25519, and with nothing else", () => {
        expect(rootSig.pq.length).toBe(29_792);
        expect(hsigPublicToBytes(root.public).length).toBe(HSIG_ROOT_PUBLIC_BYTES);
        expect(hsigSigToBytes(rootSig).length).toBe(HSIG_ROOT_SIG_BYTES);
        expect(hsigVerify("hsig-root/1", "release", message, rootSig, root.public)).toBe(true);
        expect(hsigVerify("hsig/1", "release", message, rootSig, root.public)).toBe(false);
        expect(hsigVerify("hsig-root/1", "recovery", message, rootSig, root.public)).toBe(false);
        expect(hsigVerify("hsig-root/1", "release", message, { ...rootSig, pq: flipped(rootSig.pq, 20_000) }, root.public)).toBe(false);
    });
});
