import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { configSchema } from "../config.js";
import { blobKeyOf, fileShareStore, sharePrefixOf, shareStoreRefusal, uploadKeyOf } from "./share-store.js";

/* THE DIRECTORY STORE (share-store.ts) on a real directory: a blob written as it streams, read whole or by range, refused
 * past its limit with nothing left behind, and a share's blobs removed together. The bucket store has no suite here: it
 * needs an S3 endpoint. */

const streamOf = (...chunks: Uint8Array[]): ReadableStream<Uint8Array> =>
    new ReadableStream({
        start: (controller) => {
            for (const chunk of chunks) {
                controller.enqueue(chunk);
            }
            controller.close();
        },
    });

const bytesOf = async (stream: ReadableStream<Uint8Array> | undefined): Promise<Uint8Array | undefined> =>
    stream === undefined ? undefined : new Uint8Array(await new Response(stream).arrayBuffer());

const SHARE = `AAAAAAAAAAAAAAAAAAAAAA`;

describe(`shared links: the directory store`, () => {
    it(`writes a blob as it streams and reads it back whole or by range`, async () => {
        const root = mkdtempSync(join(tmpdir(), `share-store-`));
        const store = fileShareStore(root);
        const key = blobKeyOf(SHARE, `f1-0`);
        expect(await store.put(key, streamOf(new Uint8Array([1, 2, 3]), new Uint8Array([4, 5])), 5)).toBe(5);
        expect(await bytesOf(await store.read(key))).toEqual(new Uint8Array([1, 2, 3, 4, 5]));
        expect(await bytesOf(await store.read(key, { start: 1, end: 4 }))).toEqual(new Uint8Array([2, 3, 4]));
        expect(await store.read(blobKeyOf(SHARE, `f1-1`))).toBeUndefined();
    });

    it(`keeps nothing of a blob that runs past its limit`, async () => {
        const root = mkdtempSync(join(tmpdir(), `share-store-`));
        const store = fileShareStore(root);
        const key = blobKeyOf(SHARE, `f1-0`);
        expect(await store.put(key, streamOf(new Uint8Array(4), new Uint8Array(4)), 6)).toBeUndefined();
        expect(await store.read(key)).toBeUndefined();
        expect(readdirSync(join(root, `shares`, SHARE))).toEqual([]);
    });

    it(`removes one blob, or every blob of a share and no other share's`, async () => {
        const root = mkdtempSync(join(tmpdir(), `share-store-`));
        const store = fileShareStore(root);
        const other = `BBBBBBBBBBBBBBBBBBBBBB`;
        for (const key of [blobKeyOf(SHARE, `f1-0`), blobKeyOf(SHARE, `manifest-1`), blobKeyOf(other, `f1-0`)]) {
            await store.put(key, streamOf(new Uint8Array([9])), 10);
        }
        await store.remove(blobKeyOf(SHARE, `f1-0`));
        expect(await store.read(blobKeyOf(SHARE, `f1-0`))).toBeUndefined();
        await store.removeAll(sharePrefixOf(SHARE));
        expect(await store.read(blobKeyOf(SHARE, `manifest-1`))).toBeUndefined();
        expect(await bytesOf(await store.read(blobKeyOf(other, `f1-0`)))).toEqual(new Uint8Array([9]));
        // Removing what is already gone is no error.
        await store.removeAll(sharePrefixOf(SHARE));
        await store.remove(blobKeyOf(SHARE, `f1-0`));
    });

    it(`gives every upload of a blob a key of its own, under its share`, async () => {
        const store = fileShareStore(mkdtempSync(join(tmpdir(), `share-store-`)));
        const [first, again] = [uploadKeyOf(SHARE, `f999999999-999999999`), uploadKeyOf(SHARE, `f999999999-999999999`)];
        await store.put(first, streamOf(new Uint8Array([1])), 10);
        await store.put(again, streamOf(new Uint8Array([2])), 10);
        await store.remove(first);
        expect(await bytesOf(await store.read(again))).toEqual(new Uint8Array([2]));
        await store.removeAll(sharePrefixOf(SHARE));
        expect(await store.read(again)).toBeUndefined();
    });

    it(`makes no key outside the contract's alphabet, so a key is always a safe path`, () => {
        expect(() => blobKeyOf(SHARE, `../escape`)).toThrow();
        expect(() => blobKeyOf(`..`, `f1-0`)).toThrow();
        expect(() => sharePrefixOf(`a/b`)).toThrow();
    });

    it(`names what an s3 store is missing`, () => {
        const config = (share: Record<string, string>) => configSchema.parse({ database: { url: `postgres://x` }, betterAuth: { secret: `s` }, webOrigin: `https://app.test`, share });
        expect(shareStoreRefusal(config({}))).toBeUndefined();
        expect(shareStoreRefusal(config({ storage: `s3`, s3Bucket: `b` }))).toBe(`SHARE_STORAGE=s3 needs SHARE_S3_ENDPOINT, SHARE_S3_ACCESS_KEY_ID, SHARE_S3_SECRET_ACCESS_KEY`);
        expect(
            shareStoreRefusal(config({ storage: `s3`, s3Bucket: `b`, s3Endpoint: `https://r2.example`, s3AccessKeyId: `k`, s3SecretAccessKey: `s` })),
        ).toBeUndefined();
    });
});
