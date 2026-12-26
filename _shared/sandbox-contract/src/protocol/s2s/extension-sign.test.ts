import { hsigPublicFromBytes, hsigSigFromBytes, hsigSignedBytes, hsigVerify } from "../crypto/hsig.js";
import { canonicalBytes, concatBytes, fromBase64Url, utf8 } from "./canonical.js";
import {
    extensionSignDomain,
    extensionSignDomainParts,
    extensionSignProblem,
    signExtensionPayload,
    verifyExtensionPayload,
} from "./extension-sign.js";
import { secretKeysOf } from "./keys.js";
import { keySetFor, keySetV1For } from "./s2s.testing.js";
import { hybridSign, hybridVerify, s2sSign, s2sVerify, SIGN_DOMAINS, signedBytes } from "./sign.js";

const set = keySetFor(`ops`);
const other = keySetFor(`other`);
const old = keySetV1For(`ops`);
const record = { "@type": `Article`, name: `Hello`, at: 1_764_288_000_000, tags: [`a`, `b`] };

describe("an extension sign domain", () => {
    it("is ext:<publisher.name>/<purpose>, and reads back into its halves, as nothing else does", () => {
        const domain = extensionSignDomain(`intentic.network`, `log.entry`);
        expect<string>(domain).toBe(`ext:intentic.network/log.entry`);
        expect(extensionSignDomainParts(domain)).toEqual({ extension: `intentic.network`, purpose: `log.entry` });
        for (const text of [`identity`, `ext:intentic.network/log/entry`, `ext:network/log`]) {
            expect(extensionSignDomainParts(text)).toBeUndefined();
        }
    });

    it("refuses an id that is not publisher.name and a purpose outside its pattern, naming which", () => {
        expect(extensionSignProblem(`network`, `log`)).toBe(`"network" is not an extension id (publisher.name, each a lowercase word)`);
        expect(extensionSignProblem(`intentic.network`, `log/entry`)).toBe(
            `"log/entry" is not a signing purpose: a lowercase word of up to 64 characters, dots and dashes inside`,
        );
        for (const [extension, purpose] of [
            [`Intentic.network`, `log`],
            [`intentic.net/work`, `log`],
            [`intentic.network`, `log\nentry`],
            [`intentic.network`, `.log`],
            [`intentic.network`, ``],
            [`intentic.network`, `a`.repeat(65)],
        ] as const) {
            expect(() => extensionSignDomain(extension, purpose)).toThrow(TypeError);
        }
        expect(extensionSignProblem(`intentic.network`, `a`.repeat(64))).toBeUndefined();
    });
});

describe("an extension's signature over a payload", () => {
    const sig = signExtensionPayload(`intentic.network`, `log.entry`, record, set);

    it("verifies with the signer's keys for the same extension, purpose and payload, in any key order", () => {
        expect(fromBase64Url(sig.hsig)?.length).toBe(64 + 4627);
        expect(verifyExtensionPayload(`intentic.network`, `log.entry`, record, sig, set.public)).toBe(true);
        const reordered = { tags: [`a`, `b`], at: 1_764_288_000_000, name: `Hello`, "@type": `Article` };
        expect(verifyExtensionPayload(`intentic.network`, `log.entry`, reordered, sig, set.public)).toBe(true);
    });

    it("does not verify for another purpose, another extension, another payload or another key set", () => {
        expect(verifyExtensionPayload(`intentic.network`, `log.checkpoint`, record, sig, set.public)).toBe(false);
        expect(verifyExtensionPayload(`acme.network`, `log.entry`, record, sig, set.public)).toBe(false);
        expect(verifyExtensionPayload(`intentic.network`, `log.entry`, { ...record, name: `Hullo` }, sig, set.public)).toBe(false);
        expect(verifyExtensionPayload(`intentic.network`, `log.entry`, record, sig, other.public)).toBe(false);
        expect(verifyExtensionPayload(`intentic.network`, `log.entry`, record, sig, old.public)).toBe(false);
    });

    it("answers false, never throws, for a bad id or purpose and a payload JSON cannot carry", () => {
        expect(verifyExtensionPayload(`network`, `log.entry`, record, sig, set.public)).toBe(false);
        expect(verifyExtensionPayload(`intentic.network`, `LOG`, record, sig, set.public)).toBe(false);
        // A number JSON cannot spell: canonical JSON refuses it rather than sign `null` in its place.
        expect(verifyExtensionPayload(`intentic.network`, `log.entry`, { n: Number.NaN }, sig, set.public)).toBe(false);
        expect(verifyExtensionPayload(`intentic.network`, `log.entry`, record, { hsig: `not base64!` }, set.public)).toBe(false);
    });

    it("is hsig/1 under s2s/2:ext, over its own domain and a newline then the payload's canonical bytes: any hsig/1 reader verifies it", () => {
        const signed = concatBytes(utf8(`ext:intentic.network/log.entry\n`), canonicalBytes(record));
        expect(new TextDecoder().decode(hsigSignedBytes(`s2s/2:ext`, signed).slice(0, 25))).toBe(`intentic-sig/1 s2s/2:ext\n`);
        const parsedSig = hsigSigFromBytes(`hsig/1`, fromBase64Url(sig.hsig) ?? new Uint8Array());
        const parsedKey = hsigPublicFromBytes(`hsig/1`, fromBase64Url(set.public.hsig) ?? new Uint8Array());
        expect(parsedSig !== undefined && parsedKey !== undefined && hsigVerify(`hsig/1`, `s2s/2:ext`, signed, parsedSig, parsedKey)).toBe(true);
    });

    it("kept from s2s/1, still verifies under the s2s/1 keys that made it, and under no others", () => {
        const kept = hybridSign(extensionSignDomain(`intentic.network`, `log.entry`), canonicalBytes(record), secretKeysOf(old.secret));
        expect(verifyExtensionPayload(`intentic.network`, `log.entry`, record, kept, old.public)).toBe(true);
        expect(verifyExtensionPayload(`intentic.network`, `log.entry`, record, kept, set.public)).toBe(false);
        expect(verifyExtensionPayload(`intentic.network`, `log.checkpoint`, record, kept, old.public)).toBe(false);
    });
});

describe("an extension's signature is never one of the core's", () => {
    const domain = extensionSignDomain(`intentic.network`, `log.entry`);
    const message = canonicalBytes(record);
    const sig = s2sSign(domain, message, set);
    const oldSig = hybridSign(domain, message, secretKeysOf(old.secret));

    it("has no core domain spelled like an extension's: each is a word with no `:`, `/` or newline, and none is `ext`", () => {
        expect(SIGN_DOMAINS.filter((core: string) => core === `ext` || !/^[a-z][a-z-]*$/u.test(core))).toEqual([]);
    });

    it("does not verify under any core domain, over the payload or over the extension's whole message", () => {
        for (const core of SIGN_DOMAINS) {
            expect({ core, payload: s2sVerify(core, message, sig, set.public) }).toEqual({ core, payload: false });
            expect({ core, whole: s2sVerify(core, concatBytes(utf8(`${domain}\n`), message), sig, set.public) }).toEqual({ core, whole: false });
            expect({ core, old: hybridVerify(core, signedBytes(domain, message), oldSig, old.public) }).toEqual({ core, old: false });
        }
    });

    it("and a core signature does not verify as an extension's", () => {
        for (const core of SIGN_DOMAINS) {
            const theirs = s2sSign(core, message, set);
            expect({ core, ext: verifyExtensionPayload(`intentic.network`, `log.entry`, record, theirs, set.public) }).toEqual({ core, ext: false });
        }
    });
});
