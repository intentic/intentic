import { constants, createWriteStream } from "node:fs";
import { copyFile, mkdir, rm } from "node:fs/promises";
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

// Pipes a Node readable to absPath, throwing UploadTooLargeError and removing the partial file once written bytes pass
// remaining(). Over a file already there it lands beside it first and is copied in once whole, so a body cut off mid-way
// (a dropped connection, one over the cap) leaves that file as it was; the copy keeps its mode, owner and links.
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
    const replacing = await pathExists(absPath);
    const target = replacing ? stagingOf(absPath) : absPath;
    try {
        await pipeline(source, counter, createWriteStream(target));
        if (replacing) {
            await copyFile(target, absPath, constants.COPYFILE_FICLONE);
        }
    } catch (error) {
        await rm(target, { force: true });
        throw error;
    }
    if (replacing) {
        await rm(target, { force: true });
    }
    return written;
};
