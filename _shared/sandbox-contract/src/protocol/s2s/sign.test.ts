import { fromBase64Url, toBase64Url, utf8 } from "./canonical.js";
import { extensionSignDomain } from "./extension-sign.js";
import { secretKeysOf } from "./keys.js";
import { keySetFor, keySetV1For } from "./s2s.testing.js";
import { hybridSign, hybridVerify, s2sSign, s2sVerify, signedBytes } from "./sign.js";

const set = keySetFor(`ops`);
const other = keySetFor(`other`);
const old = keySetV1For(`ops`);
const oldOther = keySetV1For(`other`);
const message = utf8(`the bytes that matter`);
const sig = s2sSign(`envelope`, message, set);
const oldSig = hybridSign(`envelope`, message, secretKeysOf(old.secret));

// The string with one byte changed.
const flipped = (text: string, at: number): string => {
    const bytes = fromBase64Url(text) ?? new Uint8Array();
    bytes[at] = (bytes[at] ?? 0) ^ 0x01;
    return toBase64Url(bytes);
};

describe("an s2s/2 signature", () => {
    it("is one hsig/1 string, Ed25519's 64 bytes then ML-DSA-87's 4627, and verifies with the signer's keys", () => {
        expect(fromBase64Url(sig.hsig)?.length).toBe(64 + 4627);
        expect(s2sVerify(`envelope`, message, sig, set.public)).toBe(true);
    });

    it("binds the domain, so a signature over an envelope is none over an identity or a session", () => {
        expect(s2sVerify(`identity`, message, sig, set.public)).toBe(false);
        expect(s2sVerify(`session`, message, sig, set.public)).toBe(false);
    });

    it("signs under an extension id longer than a suite domain could hold", () => {
        const domain = extensionSignDomain(`${`p`.repeat(60)}.${`n`.repeat(60)}`, `x`.repeat(64));
        expect(s2sVerify(domain, message, s2sSign(domain, message, set), set.public)).toBe(true);
    });

    it("does not verify with another key set, nor across versions", () => {
        expect(s2sVerify(`envelope`, message, sig, other.public)).toBe(false);
        expect(s2sVerify(`envelope`, message, sig, old.public)).toBe(false);
        expect(s2sVerify(`envelope`, message, oldSig, set.public)).toBe(false);
    });

    it("fails for a changed message, and for a changed byte in either half", () => {
        expect(s2sVerify(`envelope`, utf8(`the bytes that mattes`), sig, set.public)).toBe(false);
        for (const at of [0, 63, 64, 4690]) {
            expect(s2sVerify(`envelope`, message, { hsig: flipped(sig.hsig, at) }, set.public)).toBe(false);
        }
    });

    it("does not verify on either half alone: the other half from another signer fails it", () => {
        const theirs = fromBase64Url(s2sSign(`envelope`, message, other).hsig) ?? new Uint8Array();
        const mine = fromBase64Url(sig.hsig) ?? new Uint8Array();
        const spliced = (ed: Uint8Array, pq: Uint8Array): string => toBase64Url(new Uint8Array([...ed.slice(0, 64), ...pq.slice(64)]));
        expect(s2sVerify(`envelope`, message, { hsig: spliced(mine, theirs) }, set.public)).toBe(false);
        expect(s2sVerify(`envelope`, message, { hsig: spliced(theirs, mine) }, set.public)).toBe(false);
    });

    it("answers false, never throws, for strings that are not base64url or of the wrong length", () => {
        expect(s2sVerify(`envelope`, message, { hsig: `not base64!` }, set.public)).toBe(false);
        expect(s2sVerify(`envelope`, message, { hsig: sig.hsig.slice(0, 100) }, set.public)).toBe(false);
        expect(s2sVerify(`envelope`, message, sig, { hsig: set.public.hsig.slice(0, 40) })).toBe(false);
    });
});

describe("an s2s/1 signature, still verified", () => {
    it("verifies with the signer's s2s/1 keys over the same domain and bytes, through both entry points", () => {
        expect(fromBase64Url(oldSig.ed25519)?.length).toBe(64);
        expect(fromBase64Url(oldSig.mldsa65)?.length).toBe(3309);
        expect(hybridVerify(`envelope`, message, oldSig, old.public)).toBe(true);
        expect(s2sVerify(`envelope`, message, oldSig, old.public)).toBe(true);
    });

    it("binds the domain under s2s/1's own prefix", () => {
        expect(hybridVerify(`identity`, message, oldSig, old.public)).toBe(false);
        expect(signedBytes(`session`, utf8(`x`))).toEqual(utf8(`intentic-s2s/1 session\nx`));
    });

    it("does not verify with another key set, or with either half from another signer", () => {
        expect(hybridVerify(`envelope`, message, oldSig, oldOther.public)).toBe(false);
        const theirs = hybridSign(`envelope`, message, secretKeysOf(oldOther.secret));
        expect(hybridVerify(`envelope`, message, { ed25519: oldSig.ed25519, mldsa65: theirs.mldsa65 }, old.public)).toBe(false);
        expect(hybridVerify(`envelope`, message, { ed25519: theirs.ed25519, mldsa65: oldSig.mldsa65 }, old.public)).toBe(false);
        expect(hybridVerify(`envelope`, message, { ...oldSig, ed25519: `not base64!` }, old.public)).toBe(false);
    });
});
