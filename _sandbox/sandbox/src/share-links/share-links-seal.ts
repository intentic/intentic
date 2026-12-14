import type { FileHandle } from "node:fs/promises";
import { blockByHead, contentTypeOf } from "../public/public-files.js";
import { ISHARE_CHUNK_BYTES, ishareBlobSize, ishareChunkCount, type IshareSealer, ishareSealer, type RandomSource } from "@intentic/sandbox-contract/crypto";
import { withRegularFile } from "../store/plain-files/regular-file.js";
import { type ShareLinksPlatform, ShareLinksPlatformError } from "./share-links-platform.js";
import { type SnapshotFile, SnapshotRefusal } from "./share-links-snapshot.js";

// SEALING A FILE ON ITS WAY OUT (ishare/1): read a 64 KiB chunk, seal it, hand it to the socket, read the next once the
// socket has taken it. A 100 MB file is never held whole, let alone twice; the bytes in flight are one chunk and its seal.

// A file's sealed chunks from one descriptor, `size` bytes of it: what it held when it was opened. One that shrank under
// the read fails rather than sealing a short copy.
async function* sealedFromHandle(sealer: IshareSealer, handle: FileHandle, file: Extract<SnapshotFile, { from: "disk" }>): AsyncGenerator<Uint8Array> {
    const { size, path } = file;
    yield sealer.header;
    const count = ishareChunkCount(size);
    const buffer = Buffer.alloc(Math.min(ISHARE_CHUNK_BYTES, size));
    for (let index = 0; index < count; index += 1) {
        const start = index * ISHARE_CHUNK_BYTES;
        const want = Math.min(ISHARE_CHUNK_BYTES, size - start);
        let got = 0;
        while (got < want) {
            const { bytesRead } = await handle.read(buffer, got, want - got, start + got);
            if (bytesRead === 0) {
                throw new SnapshotRefusal(`"${path}" changed while it was being shared: share it again once it is written`);
            }
            got += bytesRead;
        }
        const plain = buffer.subarray(0, want);
        if (index === 0 && (blockByHead(plain, file.type) !== undefined || blockByHead(plain, contentTypeOf(file.real).type) !== undefined)) {
            throw new SnapshotRefusal(`"${path}" changed while it was being shared: the contents look like a credential`);
        }
        yield sealer.seal(plain, index === count - 1);
    }
}

// Bytes already in memory (a conversation's payload, a picture), sealed a chunk at a time as they are sent.
async function* sealedFromBytes(sealer: IshareSealer, bytes: Uint8Array): AsyncGenerator<Uint8Array> {
    yield sealer.header;
    const count = ishareChunkCount(bytes.length);
    for (let index = 0; index < count; index += 1) {
        yield sealer.seal(bytes.subarray(index * ISHARE_CHUNK_BYTES, (index + 1) * ISHARE_CHUNK_BYTES), index === count - 1);
    }
}

export interface SealTarget {
    readonly platform: Pick<ShareLinksPlatform, "blob">;
    readonly id: string;
    // What the blob is sealed under: the link's master for a manifest, the version's content key for a file.
    readonly key: Uint8Array;
    readonly random?: RandomSource | undefined;
}

// Seals and uploads bytes as one blob.
export const uploadBytes = async (target: SealTarget, blobId: string, bytes: Uint8Array): Promise<void> => {
    const sealer = ishareSealer(target.key, blobId, target.random);
    await target.platform.blob(target.id, blobId, { length: ishareBlobSize(bytes.length), chunks: sealedFromBytes(sealer, bytes) });
};

// Seals and uploads one file of a snapshot as one blob, answering the plaintext size sent. A file on disk is opened once,
// and its descriptor must still resolve to the checked path and size.
export const uploadFile = async (target: SealTarget, blobId: string, file: SnapshotFile): Promise<number> => {
    if (file.from === "bytes") {
        await uploadBytes(target, blobId, file.bytes);
        return file.bytes.length;
    }
    // allow(silent-catch): a file that cannot be opened is answered below as one that changed.
    const sent = await withRegularFile(file.real, { follow: false, roots: [file.real] }, async (handle, info) => {
        if (info.size !== file.size) {
            return undefined;
        }
        const sealer = ishareSealer(target.key, blobId, target.random);
        await target.platform.blob(target.id, blobId, { length: ishareBlobSize(info.size), chunks: sealedFromHandle(sealer, handle, file) });
        return info.size;
    }).catch((error: Error) => {
        if (error instanceof SnapshotRefusal || error instanceof ShareLinksPlatformError) {
            throw error;
        }
        return undefined;
    });
    if (sent === undefined) {
        throw new SnapshotRefusal(`"${file.path}" changed or went away while it was being shared: share it again once it is written`);
    }
    return sent;
};

// A size as a person reads it.
export const megabytes = (bytes: number): string => {
    const mb = bytes / 2 ** 20;
    if (mb >= 1024) {
        return `${(mb / 1024).toFixed(mb >= 10_240 ? 0 : 1)} GB`;
    }
    return mb >= 10 ? `${Math.round(mb)} MB` : `${mb.toFixed(1)} MB`;
};
