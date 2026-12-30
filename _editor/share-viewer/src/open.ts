import { AEAD_TAG_BYTES } from "@intentic/sandbox-contract/protocol/crypto/suites";
import {
    contentKeyFromText,
    ISHARE_CHUNK_BYTES,
    ISHARE_HEADER_BYTES,
    type IshareOpener,
    ishareBlobSize,
    ishareChunkCount,
    ishareChunkSpan,
    ishareManifestBlobId,
    ishareOpen,
    ishareOpener,
} from "@intentic/sandbox-contract/protocol/crypto/ishare";
import { type ShareManifest, ShareManifestSchema } from "@intentic/sandbox-contract/schemas/share-link";
import { type ByteRange, ShareApiError, type ShareApi } from "./api";

// Fetching and opening a share's blobs (ishare/1): the manifest first, then each file it names. Every byte is checked
// as it opens (AES-GCM per 64 KiB chunk, the blob's id in its key), so a blob changed, swapped for another or cut
// short fails here rather than drawing as something it is not.

// Why a blob did not open: its bytes do not open under this link's key (`sealed`: a changed key, or changed bytes),
// or they are not the size the manifest says (`size`).
export class OpenError extends Error {
    constructor(readonly reason: `sealed` | `size` | `manifest`) {
        super(`open: ${reason}`);
        this.name = `OpenError`;
    }
}

// What one share's blobs are read with: its api, the key they are sealed under (the master from the link and password
// for the manifest, the content key the manifest carries for its files), the pass a wall handed out.
export interface BlobReader {
    readonly api: ShareApi;
    readonly key: Uint8Array;
    readonly pass?: string;
}

// Bytes opened so far, of how many.
export type OpenProgress = (done: number, total: number) => void;

const SEALED_CHUNK = ISHARE_CHUNK_BYTES + AEAD_TAG_BYTES;
// A file up to this size is fetched in one request; a larger one by ranges of RANGE_CHUNKS chunks (2 MiB of plaintext
// each), RANGE_PARALLEL at a time, so its progress moves and one dropped request costs one range, not the file.
export const WHOLE_MAX_BYTES = 4 * 2 ** 20;
const RANGE_CHUNKS = 32;
const RANGE_PARALLEL = 3;
const RANGE_TRIES = 3;

type BlobOptions = { range?: ByteRange; pass?: string; signal?: AbortSignal };

const blobOptions = (reader: BlobReader, signal: AbortSignal | undefined, range?: ByteRange): BlobOptions => {
    const options: BlobOptions = {};
    if (range !== undefined) {
        options.range = range;
    }
    if (reader.pass !== undefined) {
        options.pass = reader.pass;
    }
    if (signal !== undefined) {
        options.signal = signal;
    }
    return options;
};

// An answer's body, read whole. A connection that drops while it arrives is a network failure like one that never
// answered (api.ts), unless this page called it off itself.
const bodyOf = async (response: Response): Promise<Uint8Array> => {
    try {
        return new Uint8Array(await response.arrayBuffer());
    } catch (error) {
        if (error instanceof Error && error.name === `AbortError`) {
            throw error;
        }
        throw new ShareApiError(`network`);
    }
};

// The manifest: small, of a size nobody has told this page, so fetched whole.
export const openManifest = async (reader: BlobReader, blobId: string, signal?: AbortSignal): Promise<ShareManifest> => {
    const plain = ishareOpen(reader.key, blobId, await bodyOf(await reader.api.blob(blobId, blobOptions(reader, signal))));
    if (plain === undefined) {
        throw new OpenError(`sealed`);
    }
    let json: unknown;
    try {
        json = JSON.parse(new TextDecoder().decode(plain));
    } catch {
        throw new OpenError(`manifest`);
    }
    const result = ShareManifestSchema.safeParse(json);
    // The host chooses the requested id. A file containing manifest-shaped JSON is not a manifest.
    if (!result.success || blobId !== ishareManifestBlobId(result.data.version) || !result.data.files.some((file) => file.path === result.data.entry)) {
        throw new OpenError(`manifest`);
    }
    return result.data;
};

// The reader for a version's files: the content key its manifest carries in place of the master that opened it.
export const filesReader = (reader: BlobReader, manifest: ShareManifest): BlobReader => {
    const key = contentKeyFromText(manifest.key);
    if (key === undefined) {
        throw new OpenError(`manifest`);
    }
    return { ...reader, key };
};

// One file's plaintext: `size` is the manifest's word for it, which fixes how many chunks its blob holds.
export const openFile = async (
    reader: BlobReader,
    file: { readonly blob: string; readonly size: number },
    options: { readonly onProgress?: OpenProgress; readonly signal?: AbortSignal } = {},
): Promise<Uint8Array> => {
    const out = new Uint8Array(file.size);
    const progress = progressOf(file.size, options.onProgress);
    if (file.size <= WHOLE_MAX_BYTES) {
        const response = await reader.api.blob(file.blob, blobOptions(reader, options.signal));
        await openStream(reader.key, file, response, out, progress);
        return out;
    }
    await openRanged(reader, file, out, progress, options.signal);
    return out;
};

const progressOf = (total: number, report: OpenProgress | undefined): ((bytes: number) => void) => {
    let done = 0;
    report?.(0, total);
    return (bytes) => {
        done += bytes;
        report?.(Math.min(done, total), total);
    };
};

// A whole blob as it arrives: the header first, then each sealed chunk opened the moment its last byte is in.
const openStream = async (
    key: Uint8Array,
    file: { readonly blob: string; readonly size: number },
    response: Response,
    out: Uint8Array,
    progress: (bytes: number) => void,
): Promise<void> => {
    const expected = ishareBlobSize(file.size);
    const count = ishareChunkCount(file.size);
    const pending = new Uint8Array(Math.min(expected, ISHARE_HEADER_BYTES + SEALED_CHUNK));
    let filled = 0;
    let received = 0;
    let opener: IshareOpener | undefined;
    let index = 0;

    // Moves what fits of `bytes` into `pending`; opens the header or a chunk each time `pending` holds a whole one.
    const take = (bytes: Uint8Array): void => {
        let at = 0;
        while (at < bytes.length) {
            if (index >= count) {
                throw new OpenError(`size`);
            }
            const want = opener === undefined ? ISHARE_HEADER_BYTES : spanLength(file.size, index);
            const n = Math.min(want - filled, bytes.length - at);
            pending.set(bytes.subarray(at, at + n), filled);
            filled += n;
            at += n;
            if (filled < want) {
                continue;
            }
            if (opener === undefined) {
                opener = ishareOpener(key, file.blob, pending.slice(0, ISHARE_HEADER_BYTES));
                if (opener === undefined) {
                    throw new OpenError(`sealed`);
                }
            } else {
                const plain = opener.open(index, pending.subarray(0, want), index === count - 1);
                if (plain === undefined) {
                    throw new OpenError(`sealed`);
                }
                out.set(plain, index * ISHARE_CHUNK_BYTES);
                progress(plain.length);
                index += 1;
            }
            filled = 0;
        }
    };

    const body = response.body;
    if (body === null) {
        const whole = new Uint8Array(await response.arrayBuffer());
        received = whole.length;
        take(whole);
    } else {
        const stream = body.getReader();
        for (;;) {
            const { done, value } = await stream.read();
            if (done) {
                break;
            }
            received += value.length;
            if (received > expected) {
                await stream.cancel();
                throw new OpenError(`size`);
            }
            take(value);
        }
    }
    if (received !== expected || index !== count) {
        throw new OpenError(`size`);
    }
};

const spanLength = (size: number, index: number): number => {
    const span = ishareChunkSpan(size, index);
    return span.end - span.start;
};

// A large blob by ranges: the header with the first run of chunks, then each further run, a few in flight at once.
// Ranges are what let a phone on a weak connection see the file coming in, and retry one piece instead of all of it.
const openRanged = async (
    reader: BlobReader,
    file: { readonly blob: string; readonly size: number },
    out: Uint8Array,
    progress: (bytes: number) => void,
    signal: AbortSignal | undefined,
): Promise<void> => {
    const count = ishareChunkCount(file.size);
    const runs: { readonly first: number; readonly last: number }[] = [];
    for (let first = 0; first < count; first += RANGE_CHUNKS) {
        runs.push({ first, last: Math.min(count, first + RANGE_CHUNKS) - 1 });
    }
    const rangeOf = (run: { readonly first: number; readonly last: number }): ByteRange => ({
        start: run.first === 0 ? 0 : ishareChunkSpan(file.size, run.first).start,
        end: ishareChunkSpan(file.size, run.last).end,
    });

    // The first run carries the header the opener is made from.
    const firstBytes = await fetchRange(reader, file.blob, rangeOf(runs[0]!), signal);
    if (firstBytes === `whole`) {
        // A host that ignores Range answers the whole blob; take it as one stream rather than fetch it again per run.
        const response = await reader.api.blob(file.blob, blobOptions(reader, signal));
        await openStream(reader.key, file, response, out, progress);
        return;
    }
    const opener = ishareOpener(reader.key, file.blob, firstBytes.subarray(0, ISHARE_HEADER_BYTES));
    if (opener === undefined) {
        throw new OpenError(`sealed`);
    }
    const openRun = (run: { readonly first: number; readonly last: number }, bytes: Uint8Array, offset: number): void => {
        for (let index = run.first; index <= run.last; index += 1) {
            const span = ishareChunkSpan(file.size, index);
            const plain = opener.open(index, bytes.subarray(span.start - offset, span.end - offset), span.last);
            if (plain === undefined) {
                throw new OpenError(`sealed`);
            }
            out.set(plain, index * ISHARE_CHUNK_BYTES);
            progress(plain.length);
        }
    };
    openRun(runs[0]!, firstBytes, 0);

    let next = 1;
    const worker = async (): Promise<void> => {
        while (next < runs.length) {
            const run = runs[next]!;
            next += 1;
            const range = rangeOf(run);
            const bytes = await fetchRange(reader, file.blob, range, signal);
            if (bytes === `whole`) {
                throw new OpenError(`size`);
            }
            openRun(run, bytes, range.start);
        }
    };
    await Promise.all(Array.from({ length: Math.min(RANGE_PARALLEL, runs.length - 1) }, worker));
};

// One range's bytes, exactly as long as asked; `whole` when the host answered the whole blob instead (200).
const fetchRange = async (reader: BlobReader, blobId: string, range: ByteRange, signal: AbortSignal | undefined): Promise<Uint8Array | `whole`> => {
    let failure: unknown;
    for (let attempt = 0; attempt < RANGE_TRIES; attempt += 1) {
        try {
            const response = await reader.api.blob(blobId, blobOptions(reader, signal, range));
            if (response.status !== 206) {
                await response.body?.cancel();
                return `whole`;
            }
            const bytes = await bodyOf(response);
            if (bytes.length !== range.end - range.start) {
                throw new OpenError(`size`);
            }
            return bytes;
        } catch (error) {
            // Only a dropped connection is worth another try; a refusal or a wrong size will say the same again.
            if (!(error instanceof ShareApiError) || error.code !== `network`) {
                throw error;
            }
            failure = error;
        }
    }
    throw failure;
};
