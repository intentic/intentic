import { blake3 } from "@noble/hashes/blake3.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { faceOfHash, identityHash, nameOfHash } from "./key-face.js";

// The names are read off Atlas's own @app_/names for the same hashes, so a key wears one name in both. The faces are
// Cameo's (./cameo.ts), pinned by digest: an edit here or to the art that moved either would rename or redraw every key
// a reader already knows, so a deliberate redraw re-pins them.
const ATLAS = [
    { hash: `c24ef889304294416d6d6c30392f1e556c4cb3c3861e26200f3606f48b64a78d`, name: `Totally implicit wildfowl`, face: `8cfd151e5682f029c6fc44fcf8b7777b0a45a25e4fb5019a037e62acb3c65a98` },
    { hash: `f1cfc82f94750a61f70bdc06fef41f7a832e4050b2d0a28f8f439291f59d68ea`, name: `Part preliminary wolf`, face: `dd41f93b3a4d414420e31c059528c68216ef010dc706ea8c10f674a292b75f88` },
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

    it(`draws the name Atlas draws for the same hash, and the face pinned for it`, () => {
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
