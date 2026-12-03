import { blake3 } from "@noble/hashes/blake3.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { faceOfHash, identityHash, nameOfHash } from "./identity.js";

// Read off Atlas's own @app_/avatars and @app_/names (DiceBear 9.4.0) for the same hashes: a key wears one face and one
// name in both, and an edit here that changed either would rename or redraw every key a reader already knows.
const ATLAS = [
    { hash: `c24ef889304294416d6d6c30392f1e556c4cb3c3861e26200f3606f48b64a78d`, name: `Totally implicit wildfowl`, face: `c509fba8ab293f7c0c7b5a6237019423f2e6192894ac2d38582110e79ed45746` },
    { hash: `f1cfc82f94750a61f70bdc06fef41f7a832e4050b2d0a28f8f439291f59d68ea`, name: `Part preliminary wolf`, face: `7c2b714119e4643dce3fd17db508bc246798ccea30f107c2d7f506c2ae9fc97c` },
] as const;

describe(`a key's identity`, () => {
    it(`hashes an Atlas key as Atlas does, a Nostr key as its bytes, and anything else as its text`, () => {
        const falcon = btoa(String.fromCharCode(...Array.from({ length: 897 }, (_, index) => index % 256)));
        expect(identityHash(falcon)).toBe(bytesToHex(blake3(Uint8Array.from(atob(falcon), (char) => char.charCodeAt(0)))));
        const nostr = `3bf0c63fcb93463407af97a5e5ee64fa883d107ef9e558472c4eb9aaaefa459d`;
        expect(identityHash(nostr)).toBe(ATLAS[1].hash);
        expect(identityHash(`did:plc:z72`)).toBe(bytesToHex(blake3(utf8ToBytes(`did:plc:z72`))));
        // A short word that happens to be valid base64 is still a word.
        expect(identityHash(`Lobsters`)).toBe(bytesToHex(blake3(utf8ToBytes(`Lobsters`))));
    });

    it(`draws the name and the face Atlas draws for the same hash`, () => {
        for (const { hash, name, face } of ATLAS) {
            expect(nameOfHash(hash)).toBe(name);
            expect(bytesToHex(sha256(utf8ToBytes(faceOfHash(hash))))).toBe(face);
        }
    });

    it(`draws an inline picture that fetches nothing, the same each time, and another for another key`, () => {
        const [first, second] = ATLAS;
        expect(faceOfHash(first.hash)).toMatch(/^data:image\/svg\+xml;utf8,/u);
        expect(faceOfHash(first.hash)).toBe(faceOfHash(first.hash));
        expect(faceOfHash(first.hash)).not.toBe(faceOfHash(second.hash));
        expect(nameOfHash(first.hash)).not.toBe(nameOfHash(second.hash));
    });
});
