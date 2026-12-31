import { constants, createWriteStream } from "node:fs";
import { copyFile, mkdir, rename, rm } from "node:fs/promises";
import { dirname } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { pathExists, stagingOf } from "@intentic/base/fs";
import { nodeStream } from "@intentic/base/web-stream";

// Only bounds a single upload/archive against filling disk; higher than MAX_RAW_BYTES since nothing buffers.
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024 * 1024;

// Thrown by the streaming writers past the byte limit; routes map it to 413.
export class UploadTooLargeError extends Error {
    constructor() {
        super("file too large");
    }
}

// Streams a request body straight to disk, creating parent dirs and aborting (deleting the partial file) past `limit`.
// Never buffers in full; the archive route reuses this via writeStreamCounted for its own counting and cleanup.
export const writeWorkspaceFileStream = async (absPath: string, body: ReadableStream<Uint8Array>, limit: number, offset = 0): Promise<void> => {
    await mkdir(dirname(absPath), { recursive: true });
    await writeStreamCounted(Readable.fromWeb(nodeStream(body)), absPath, () => limit - offset, offset);
};

// Pipes a Node readable to absPath, throwing UploadTooLargeError once written bytes pass remaining(). It lands beside its
// name and takes it once whole, so a body cut off mid-way (a dropped connection, one over the cap) leaves what stands
// there as it was. That holds for a new file too (2026-12-31): written under its own name, one whose connection dropped
// was still being written as the retry finished, and took the retry's file away with its own. Over a file already there
// it is copied in, which keeps that file's mode, owner and links.
// The archive extractor passes a shrinking budget so the cap spans the whole tar, not each entry.
export const writeStreamCounted = async (source: Readable, absPath: string, remaining: () => number, offset = 0): Promise<number> => {
    let written = 0;
    const counter = new Transform({
        transform(chunk: Buffer, _enc, cb) {
            written += chunk.byteLength;
            if (written > remaining()) {
                cb(new UploadTooLargeError());
                return;
            }
            cb(undefined, chunk);
        },
    });
    // A later part of a split upload writes in place, since part 0 already created the file, and keeps it when it fails:
    // a retry resends from part 0 and overwrites it.
    if (offset > 0) {
        await pipeline(source, counter, createWriteStream(absPath, { flags: "r+", start: offset }));
        return written;
    }
    const staged = stagingOf(absPath);
    try {
        await pipeline(source, counter, createWriteStream(staged));
        await ((await pathExists(absPath)) ? copyFile(staged, absPath, constants.COPYFILE_FICLONE) : rename(staged, absPath));
        return written;
    } finally {
        // Not there any more where it was renamed.
        await rm(staged, { force: true });
    }
};
