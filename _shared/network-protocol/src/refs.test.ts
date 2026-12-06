import { canonicalJson, fromBase64, fromBase64Url, toBase64, toBase64Url } from "./bytes.js";
import { formatRef, parseRef, readRef } from "./log-refs.js";
import { blobUri, formatReference, parseReference, referenceField, referenceOf } from "./refs.js";

const AUTHOR = `ia${"a".repeat(52)}`;
const ID = "ab".repeat(32);

describe("references", () => {
    it("reads each inp: form by author id and spells it back the same", () => {
        for (const uri of [`inp://${AUTHOR}`, `inp://${AUTHOR}/${ID}`, `inp://${AUTHOR}/Person/self`]) {
            const ref = parseReference(uri);
            expect(ref === undefined ? undefined : formatReference(ref)).toBe(uri);
        }
        expect(parseReference(`inp://${AUTHOR}/${ID}`)).toEqual({ kind: "envelope", author: AUTHOR, id: ID });
        expect(parseReference(`inp://${AUTHOR}/Comment/3l2a`)).toEqual({ kind: "record", author: AUTHOR, key: "Comment/3l2a" });
    });

    it("never names an author by a host, and refuses what is not a reference", () => {
        for (const uri of [
            "inp://alice.example",
            `inp://alice.example/${ID}`,
            `inp://${AUTHOR.toUpperCase()}`,
            // A key id is not an author id: an author is named by its inception, never by one of its keys.
            `inp://ik${"a".repeat(52)}`,
            `inp://${AUTHOR}/${ID.slice(2)}`,
            `inp://${AUTHOR}/post/1`,
            `inp://${AUTHOR}/7/${ID}`,
            "http://example.com/",
            "nostr:xyz",
            "at://",
        ]) {
            expect(parseReference(uri)).toBeUndefined();
        }
    });

    it("reads other networks' records, an ATProto one with its CID", () => {
        const cid = "bafyreie5737gdxlw5i64vzichcalba3z2v5n6icifvx5xytvske7mr3hpm";
        expect(parseReference("at://did:plc:abc123/app.bsky.feed.post/3k2a", cid)).toEqual({ kind: "at", uri: "at://did:plc:abc123/app.bsky.feed.post/3k2a", cid });
        expect(parseReference(`nostr:${ID}`)).toEqual({ kind: "nostr", id: ID });
        expect(parseReference("https://example.com/a?b=1")).toEqual({ kind: "web", url: "https://example.com/a?b=1" });
        expect(referenceField({ kind: "at", uri: "at://did:plc:abc123/app.bsky.feed.post/3k2a", cid })).toEqual({ "@id": "at://did:plc:abc123/app.bsky.feed.post/3k2a", cid });
    });

    it("names a blob by its hash, the same wherever it is stored", () => {
        const uri = blobUri(new Uint8Array([104, 105]));
        expect(uri).toBe("ni:///sha-256;j0NDRmSPa5bfid2pAcUXaxCm2Dlh3TwayItZstwyeqQ");
        expect(parseReference(uri)).toEqual({ kind: "blob", sha256: "8f434346648f6b96df89dda901c5176b10a6d83961dd3c1ac88b59b2dc327aa4" });
        expect(parseReference("ni:///sha-256;short")).toBeUndefined();
    });

    it("takes a reference out of a record field", () => {
        expect(referenceOf({ "@id": `inp://${AUTHOR}` })).toEqual({ kind: "author", author: AUTHOR });
        expect(referenceOf(undefined)).toBeUndefined();
    });
});

describe("the strict log's references", () => {
    it("still reads inp://<host> forms for the parked ledger", () => {
        const entry = `inp://alice.example/42/${ID}`;
        expect(parseRef(entry)).toEqual({ kind: "entry", address: "alice.example", seq: 42, leaf: ID });
        expect(formatRef({ kind: "author", address: "box.intentic.dev:8443" })).toBe("inp://box.intentic.dev:8443");
        expect(parseRef(`inp://alice.example/042/${ID}`)).toBeUndefined();
    });

    it("reads either version, saying which spelling names a host", () => {
        expect(readRef(`inp://${AUTHOR}`)).toEqual({ uri: `inp://${AUTHOR}`, category: "author", strictLog: false });
        expect(readRef("inp://alice.example")).toEqual({ uri: "inp://alice.example", category: "author", strictLog: true });
        expect(readRef(`inp://alice.example/1/${ID}`)?.category).toBe("content");
        expect(readRef(blobUri(new Uint8Array([1])))?.category).toBe("blob");
    });
});

describe("bytes", () => {
    it("spells JSON one way, keys sorted at every depth", () => {
        expect(canonicalJson({ b: [{ z: 1, a: 2 }], a: "x" })).toBe(`{"a":"x","b":[{"a":2,"z":1}]}`);
        expect(() => canonicalJson({ a: undefined })).toThrow();
    });

    it("reads only the canonical base64 and base64url of a value", () => {
        const bytes = Uint8Array.from({ length: 32 }, (_, at) => at * 7);
        expect(fromBase64(toBase64(bytes))).toEqual(bytes);
        expect(fromBase64("AB==")).toBeUndefined();
        expect(fromBase64("not base64")).toBeUndefined();
        expect(fromBase64Url(toBase64Url(bytes))).toEqual(bytes);
        expect(fromBase64Url("AB")).toBeUndefined();
        expect(fromBase64Url("A+==")).toBeUndefined();
    });
});
