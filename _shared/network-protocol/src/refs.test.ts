import { canonicalJson, fromBase64, toBase64 } from "./bytes.js";
import { blobUri, formatRef, parseRef, refField, refOf } from "./refs.js";

const LEAF = "ab".repeat(32);

describe("references", () => {
    it("reads each inp: form and spells it back the same", () => {
        for (const uri of ["inp://alice.example", `inp://alice.example/42/${LEAF}`, "inp://alice.example/Person/self", `inp://box.intentic.dev:8443/0/${LEAF}`]) {
            const ref = parseRef(uri);
            expect(ref === undefined ? undefined : formatRef(ref)).toBe(uri);
        }
        expect(parseRef(`inp://alice.example/42/${LEAF}`)).toEqual({ kind: "entry", address: "alice.example", seq: 42, leaf: LEAF });
    });

    it("refuses what is not a reference", () => {
        for (const uri of ["inp://Alice.Example", "inp://alice.example/42", `inp://alice.example/042/${LEAF}`, "inp://alice.example/post/1", "http://example.com/", "nostr:xyz", "at://"]) {
            expect(parseRef(uri)).toBeUndefined();
        }
    });

    it("reads other networks' records, an ATProto one with its CID", () => {
        const cid = "bafyreie5737gdxlw5i64vzichcalba3z2v5n6icifvx5xytvske7mr3hpm";
        expect(parseRef("at://did:plc:abc123/app.bsky.feed.post/3k2a", cid)).toEqual({ kind: "at", uri: "at://did:plc:abc123/app.bsky.feed.post/3k2a", cid });
        expect(parseRef(`nostr:${LEAF}`)).toEqual({ kind: "nostr", id: LEAF });
        expect(parseRef("https://example.com/a?b=1")).toEqual({ kind: "web", url: "https://example.com/a?b=1" });
        expect(refField({ kind: "at", uri: "at://did:plc:abc123/app.bsky.feed.post/3k2a", cid })).toEqual({ "@id": "at://did:plc:abc123/app.bsky.feed.post/3k2a", cid });
    });

    it("names a blob by its hash, the same wherever it is stored", () => {
        const uri = blobUri(new Uint8Array([104, 105]));
        expect(uri).toBe("ni:///sha-256;j0NDRmSPa5bfid2pAcUXaxCm2Dlh3TwayItZstwyeqQ");
        expect(parseRef(uri)).toEqual({ kind: "blob", sha256: "8f434346648f6b96df89dda901c5176b10a6d83961dd3c1ac88b59b2dc327aa4" });
        expect(parseRef("ni:///sha-256;short")).toBeUndefined();
    });

    it("takes a reference out of a record field", () => {
        expect(refOf({ "@id": "inp://alice.example" })).toEqual({ kind: "author", address: "alice.example" });
        expect(refOf(undefined)).toBeUndefined();
    });
});

describe("bytes", () => {
    it("spells JSON one way, keys sorted at every depth", () => {
        expect(canonicalJson({ b: [{ z: 1, a: 2 }], a: "x" })).toBe(`{"a":"x","b":[{"a":2,"z":1}]}`);
        expect(() => canonicalJson({ a: undefined })).toThrow();
    });

    it("reads only the canonical base64 of a value", () => {
        const bytes = Uint8Array.from({ length: 32 }, (_, at) => at * 7);
        expect(fromBase64(toBase64(bytes))).toEqual(bytes);
        expect(fromBase64("AB==")).toBeUndefined();
        expect(fromBase64("not base64")).toBeUndefined();
    });
});
