import { randomBytes } from "node:crypto";
import { mkdir, open, rename, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type { Config } from "../config.js";

/* WHERE A SHARED LINK'S CIPHERTEXT IS KEPT (docs/architecture/platform.md "Shared links"). Two stores behind one shape:
 * a directory (SHARE_STORAGE=fs, the default, for development and self-hosting) and an S3-compatible bucket
 * (SHARE_STORAGE=s3, meant for Cloudflare R2, through Bun's own S3 client). Neither sees anything but sealed bytes. A key
 * is `shares/<share id>/<blob id>_<nonce>`, both ids checked against the contract's alphabet before a key is made, so a
 * key is also a safe relative path. The nonce is each upload's own (2026-12-22; a row from before has none): the id of an
 * abandoned upload may be sent again, and a purge of the first, slow or failed and retried by a later sweep, would delete
 * the second under a key they shared, leaving a live blob with no bytes. */

// A byte range, end exclusive.
export interface ByteRange {
    readonly start: number;
    readonly end: number;
}

export interface ShareStore {
    readonly kind: `fs` | `s3`;
    // Writes `body` under `key` as it arrives, never holding it whole: the bytes written, or undefined when it ran past
    // `limit`, in which case nothing is kept.
    readonly put: (key: string, body: ReadableStream<Uint8Array>, limit: number) => Promise<number | undefined>;
    // The object's bytes, or the range of them; undefined when it is not there.
    readonly read: (key: string, range?: ByteRange) => Promise<ReadableStream<Uint8Array> | undefined>;
    readonly remove: (key: string) => Promise<void>;
    // Every object under `prefix` (a share's `shares/<id>/`).
    readonly removeAll: (prefix: string) => Promise<void>;
}

const KEY = /^shares\/[A-Za-z0-9_-]{1,64}(\/[A-Za-z0-9_-]{1,64})?\/?$/u;

const checkedKey = (key: string): string => {
    if (!KEY.test(key)) {
        throw new Error(`not a share store key: ${key.slice(0, 160)}`);
    }
    return key;
};

const SEGMENT = /^[A-Za-z0-9_-]{1,64}$/u;

// One id of a key, alone: a share id carrying a `/` would otherwise make another share's blob key into its prefix.
const segment = (id: string): string => {
    if (!SEGMENT.test(id)) {
        throw new Error(`not a share or blob id: ${id.slice(0, 80)}`);
    }
    return id;
};

export const blobKeyOf = (shareId: string, blobId: string): string => `shares/${segment(shareId)}/${segment(blobId)}`;
// The key one upload of a blob is written under, which no other upload ever has.
export const uploadKeyOf = (shareId: string, blobId: string): string => `${blobKeyOf(shareId, blobId)}_${randomBytes(8).toString(`hex`)}`;
export const sharePrefixOf = (shareId: string): string => `shares/${segment(shareId)}/`;

// Counts what passes through, and errors the stream once it runs past `limit`.
const counted = (body: ReadableStream<Uint8Array>, limit: number) => {
    const state = { bytes: 0, over: false };
    const stream = body.pipeThrough(
        new TransformStream<Uint8Array, Uint8Array>({
            transform: (chunk, controller) => {
                state.bytes += chunk.byteLength;
                if (state.bytes > limit) {
                    state.over = true;
                    controller.error(new Error(`past ${limit} bytes`));
                    return;
                }
                controller.enqueue(chunk);
            },
        }),
    );
    return { stream, state };
};

/* The directory store: each blob a file, written beside its final name and renamed into place once whole, so a reader
 * never meets half a blob and a failed upload leaves only a `.part` file the next removal of its share takes. */
export const fileShareStore = (root: string): ShareStore => {
    const pathOf = (key: string): string => join(root, checkedKey(key));
    return {
        kind: `fs`,
        put: async (key, body, limit) => {
            const target = pathOf(key);
            await mkdir(dirname(target), { recursive: true });
            const partial = `${target}.part-${randomBytes(6).toString(`hex`)}`;
            const handle = await open(partial, `wx`);
            const { stream, state } = counted(body, limit);
            let failure: unknown;
            try {
                for await (const chunk of stream) {
                    await handle.writeFile(chunk);
                }
            } catch (error) {
                failure = error;
            } finally {
                await handle.close();
            }
            if (failure !== undefined) {
                await rm(partial, { force: true });
                if (state.over) {
                    return undefined;
                }
                throw failure;
            }
            await rename(partial, target);
            return state.bytes;
        },
        read: async (key, range) => {
            const file = Bun.file(pathOf(key));
            if (!(await file.exists())) {
                return undefined;
            }
            return (range === undefined ? file : file.slice(range.start, range.end)).stream();
        },
        remove: async (key) => {
            await rm(pathOf(key), { force: true });
        },
        removeAll: async (prefix) => {
            await rm(pathOf(prefix), { recursive: true, force: true });
        },
    };
};

// The object's bytes once the first of them came, or undefined for a key the bucket does not hold: Bun's client asks
// for an object only when its stream is read, so a missing one would otherwise fail a viewer's answer halfway, after
// its 200. Peeking costs no request of its own.
const arrived = async (stream: ReadableStream<Uint8Array>): Promise<ReadableStream<Uint8Array> | undefined> => {
    const reader = stream.getReader();
    const first = await reader.read().catch((error: Error) => {
        if (`code` in error && error.code === `NoSuchKey`) {
            return undefined;
        }
        throw error;
    });
    if (first === undefined) {
        return undefined;
    }
    return new ReadableStream<Uint8Array>({
        start: (controller) => {
            if (first.done) {
                controller.close();
            } else {
                controller.enqueue(first.value);
            }
        },
        pull: async (controller) => {
            const next = await reader.read();
            if (next.done) {
                controller.close();
            } else {
                controller.enqueue(next.value);
            }
        },
        cancel: (reason) => reader.cancel(reason),
    });
};

/* The bucket store, on Bun's S3 client: a write streams up as a multipart upload, a range read is a ranged GET. An
 * upload cut off for its size is deleted, since the client may already have sent parts of it. */
const s3ShareStore = (options: {
    readonly bucket: string;
    readonly endpoint: string;
    readonly region: string;
    readonly accessKeyId: string;
    readonly secretAccessKey: string;
}): ShareStore => {
    const client = new Bun.S3Client(options);
    return {
        kind: `s3`,
        put: async (key, body, limit) => {
            const { stream, state } = counted(body, limit);
            try {
                await client.write(checkedKey(key), new Response(stream), { type: `application/octet-stream` });
            } catch (error) {
                if (!state.over) {
                    throw error;
                }
                // allow(silent-catch): an object never created has nothing to delete; a leftover is the share purge's
                await client.delete(key).catch(() => undefined);
                return undefined;
            }
            return state.bytes;
        },
        read: async (key, range) => {
            const file = client.file(checkedKey(key));
            return arrived((range === undefined ? file : file.slice(range.start, range.end)).stream());
        },
        remove: async (key) => {
            await client.delete(checkedKey(key));
        },
        removeAll: async (prefix) => {
            let continuationToken: string | undefined;
            do {
                const ask: Bun.S3ListObjectsOptions = { prefix: checkedKey(prefix) };
                if (continuationToken !== undefined) {
                    ask.continuationToken = continuationToken;
                }
                const page = await client.list(ask);
                for (const object of page.contents ?? []) {
                    await client.delete(object.key);
                }
                continuationToken = page.isTruncated === true ? page.nextContinuationToken : undefined;
            } while (continuationToken !== undefined);
        },
    };
};

// What SHARE_STORAGE says is wrong, or undefined when the store it names can be made.
export const shareStoreRefusal = (config: Pick<Config, "share">): string | undefined => {
    const { share } = config;
    if (share.storage !== `s3`) {
        return undefined;
    }
    const missing = (
        [
            [`SHARE_S3_BUCKET`, share.s3Bucket],
            [`SHARE_S3_ENDPOINT`, share.s3Endpoint],
            [`SHARE_S3_ACCESS_KEY_ID`, share.s3AccessKeyId],
            [`SHARE_S3_SECRET_ACCESS_KEY`, share.s3SecretAccessKey],
        ] as const
    )
        .filter(([, value]) => value === ``)
        .map(([name]) => name);
    return missing.length === 0 ? undefined : `SHARE_STORAGE=s3 needs ${missing.join(`, `)}`;
};

// The store the config names; the directory store's default is `.local/shares` under the working directory.
export const shareStoreOf = (config: Pick<Config, "share">): ShareStore => {
    const { share } = config;
    if (share.storage === `s3`) {
        const refusal = shareStoreRefusal(config);
        if (refusal !== undefined) {
            throw new Error(refusal);
        }
        return s3ShareStore({
            bucket: share.s3Bucket,
            endpoint: share.s3Endpoint,
            region: share.s3Region,
            accessKeyId: share.s3AccessKeyId,
            secretAccessKey: share.s3SecretAccessKey,
        });
    }
    return fileShareStore(resolve(share.dir === `` ? join(process.cwd(), `.local`, `shares`) : share.dir));
};
