import {
    base64UrlToBytes,
    bytesToBase64Url,
    contentKeyFromText,
    ISHARE_CHUNK_BYTES,
    ISHARE_HEADER_BYTES,
    ishareBlobSize,
    ishareChunkCount,
    ishareChunkSpan,
    ishareMasterKey,
    ishareOpen,
    ishareOpener,
    isharePasswordCheck,
    isharePasswordKey,
    ishareSeal,
    ishareSealer,
    linkSecretFromText,
    newContentKey,
    newLinkSecret,
    newPasswordSalt,
    newShareId,
    shareLinkUrl,
} from "./ishare.js";
import { z } from "zod";

const id = newShareId();
const secret = newLinkSecret();
const master = ishareMasterKey({ id, secret });
// Two and a half chunks, every byte different from its neighbour's.
const plaintext = Uint8Array.from({ length: ISHARE_CHUNK_BYTES * 2 + 1234 }, (_, at) => (at * 31) % 251);

const flipped = (bytes: Uint8Array, at: number): Uint8Array => {
    const copy = bytes.slice();
    copy[at] = (copy[at] ?? 0) ^ 0x01;
    return copy;
};

describe("ishare/1 blobs", () => {
    it("opens what it sealed, at the size it says", () => {
        const blob = ishareSeal(master, "file-1", plaintext);
        expect(blob.length).toBe(ishareBlobSize(plaintext.length));
        expect(ishareOpen(master, "file-1", blob)).toEqual(plaintext);
    });

    it("seals an empty file as one empty last chunk, and a file of exactly one chunk as one", () => {
        expect(ishareChunkCount(0)).toBe(1);
        expect(ishareOpen(master, "empty", ishareSeal(master, "empty", new Uint8Array()))).toEqual(new Uint8Array());
        const whole = plaintext.subarray(0, ISHARE_CHUNK_BYTES);
        expect(ishareChunkCount(whole.length)).toBe(1);
        expect(ishareOpen(master, "one", ishareSeal(master, "one", whole))).toEqual(whole);
    });

    it("refuses a changed byte anywhere, header included", () => {
        const blob = ishareSeal(master, "file-1", plaintext);
        for (const at of [0, 4, 10, ISHARE_HEADER_BYTES, ISHARE_HEADER_BYTES + ISHARE_CHUNK_BYTES + 20, blob.length - 1]) {
            expect(ishareOpen(master, "file-1", flipped(blob, at))).toBeUndefined();
        }
    });

    it("refuses a blob cut at a chunk boundary, since its new last chunk was sealed as a middle one", () => {
        const blob = ishareSeal(master, "file-1", plaintext);
        const twoChunks = ishareChunkSpan(plaintext.length, 1).end;
        expect(ishareOpen(master, "file-1", blob.subarray(0, twoChunks))).toBeUndefined();
    });

    it("refuses one file's bytes handed out as another's, and another share's key", () => {
        const blob = ishareSeal(master, "file-1", plaintext);
        expect(ishareOpen(master, "file-2", blob)).toBeUndefined();
        expect(ishareOpen(ishareMasterKey({ id: newShareId(), secret }), "file-1", blob)).toBeUndefined();
        expect(ishareOpen(ishareMasterKey({ id, secret: newLinkSecret() }), "file-1", blob)).toBeUndefined();
    });

    it("opens one chunk at a time from the span a range request would fetch", () => {
        const blob = ishareSeal(master, "file-1", plaintext);
        const opener = ishareOpener(master, "file-1", blob.subarray(0, ISHARE_HEADER_BYTES));
        const parts = Array.from({ length: ishareChunkCount(plaintext.length) }, (_, index) => {
            const span = ishareChunkSpan(plaintext.length, index);
            return opener?.open(index, blob.subarray(span.start, span.end), span.last);
        });
        expect(parts.map((part) => part?.length)).toEqual([ISHARE_CHUNK_BYTES, ISHARE_CHUNK_BYTES, 1234]);
        expect(ishareChunkSpan(plaintext.length, 2).end).toBe(blob.length);
        expect(() => ishareChunkSpan(plaintext.length, 3)).toThrow();
    });

    it("streams the same blob a whole seal makes, and refuses a chunk after the last or a short middle one", () => {
        const sealer = ishareSealer(master, "streamed");
        const sealed = [sealer.header, sealer.seal(plaintext.subarray(0, ISHARE_CHUNK_BYTES), false), sealer.seal(plaintext.subarray(ISHARE_CHUNK_BYTES, ISHARE_CHUNK_BYTES + 5), true)];
        const blob = new Uint8Array(sealed.reduce((sum, part) => sum + part.length, 0));
        let at = 0;
        for (const part of sealed) {
            blob.set(part, at);
            at += part.length;
        }
        expect(ishareOpen(master, "streamed", blob)).toEqual(plaintext.subarray(0, ISHARE_CHUNK_BYTES + 5));
        expect(() => sealer.seal(new Uint8Array(), true)).toThrow();
        expect(() => ishareSealer(master, "short").seal(new Uint8Array(10), false)).toThrow();
    });

    it("refuses ids a URL could not carry as themselves", () => {
        expect(() => ishareSeal(master, "a/b", plaintext)).toThrow();
        expect(() => ishareMasterKey({ id: "", secret })).toThrow();
    });
});

describe("ishare/1 passwords", () => {
    it("needs both the link's secret and the password, and checks the password without the secret", async () => {
        const salt = newPasswordSalt();
        const passwordKey = await isharePasswordKey({ id, password: "correct horse", salt });
        const guarded = ishareMasterKey({ id, secret, passwordKey });
        const blob = ishareSeal(guarded, "file-1", plaintext);
        expect(ishareOpen(master, "file-1", blob)).toBeUndefined();
        expect(ishareOpen(guarded, "file-1", blob)).toEqual(plaintext);

        const wrongKey = await isharePasswordKey({ id, password: "correct horsf", salt });
        expect(ishareOpen(ishareMasterKey({ id, secret, passwordKey: wrongKey }), "file-1", blob)).toBeUndefined();
        expect(isharePasswordCheck(id, passwordKey)).toEqual(isharePasswordCheck(id, passwordKey));
        expect(isharePasswordCheck(id, wrongKey)).not.toEqual(isharePasswordCheck(id, passwordKey));
        // The check is not the key, so the platform holding the first learns nothing that opens a blob.
        expect(isharePasswordCheck(id, passwordKey)).not.toEqual(guarded);
    });

    it("reads a password as NFKC, so the same word typed on two keyboards opens", async () => {
        const salt = newPasswordSalt();
        const composed = await isharePasswordKey({ id, password: "caf\u00e9", salt });
        const decomposed = await isharePasswordKey({ id, password: "cafe\u0301", salt });
        expect(decomposed).toEqual(composed);
    });
});

describe("ishare/1 links", () => {
    it("puts the secret in the fragment and reads it back", () => {
        const url = shareLinkUrl("https://share.example/", id, secret);
        expect(url).toBe(`https://share.example/s/${id}#${bytesToBase64Url(secret)}`);
        expect(linkSecretFromText(new URL(url).hash)).toEqual(secret);
        expect(linkSecretFromText("#short")).toBeUndefined();
        expect(base64UrlToBytes("not base64!")).toBeUndefined();
    });
});

describe("ishare/1 content keys", () => {
    const Carried = z.object({ key: z.string() });
    // The key a sealed manifest carries, as a viewer reads it.
    const carriedKey = (key: Uint8Array, blobId: string, blob: Uint8Array): Uint8Array | undefined => {
        const plain = ishareOpen(key, blobId, blob);
        const parsed = Carried.safeParse(plain === undefined ? undefined : JSON.parse(new TextDecoder().decode(plain)));
        return parsed.success ? contentKeyFromText(parsed.data.key) : undefined;
    };
    const manifestOver = (key: Uint8Array, blobId: string, content: Uint8Array): Uint8Array =>
        ishareSeal(key, blobId, new TextEncoder().encode(JSON.stringify({ key: bytesToBase64Url(content) })));

    it("seals a version's files under the key its manifest carries, so a new master re-seals the manifest alone", async () => {
        const content = newContentKey();
        const file = ishareSeal(content, "f1-0", plaintext);
        const key = carriedKey(master, "manifest-1", manifestOver(master, "manifest-1", content));
        expect(key).toEqual(content);
        expect(ishareOpen(key ?? new Uint8Array(), "f1-0", file)).toEqual(plaintext);
        // The master alone opens no file, and the same file blob still opens behind a password's master.
        expect(ishareOpen(master, "f1-0", file)).toBeUndefined();
        const passwordKey = await isharePasswordKey({ id, password: "new", salt: newPasswordSalt() });
        const guarded = ishareMasterKey({ id, secret, passwordKey });
        const resealed = manifestOver(guarded, "manifest-2", content);
        expect(carriedKey(master, "manifest-2", resealed)).toBeUndefined();
        expect(ishareOpen(carriedKey(guarded, "manifest-2", resealed) ?? new Uint8Array(), "f1-0", file)).toEqual(plaintext);
        expect(contentKeyFromText(bytesToBase64Url(secret.subarray(1)))).toBeUndefined();
    });
});
