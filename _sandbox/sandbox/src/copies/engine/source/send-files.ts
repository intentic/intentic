import { closeSync, constants, fstatSync, openSync, readSync, realpathSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { alreadyCompressed } from "../../../portability/bundle-gzip.js";
import { BLOCK_BYTES } from "../wire/frames.js";
import { RECORD, RECORD_HEAD_BYTES, wholeMs, writeRecordHead } from "../wire/records.js";

// Files read off the disk into blocks to seal, on a copy thread (threads/copy-worker.ts): synchronous, since a small file
// is four system calls and each would cost more than itself as a promise.

export interface FileToSend {
    readonly n: number;
    // Below the tree's root; empty when the tree is this one file.
    readonly path: string;
    // A part of it; absent, all of it.
    readonly from?: number;
    readonly length?: number;
}

export interface Block {
    readonly bytes: Buffer;
    // Mostly compressed already.
    readonly packed: boolean;
}

// A file up to this goes into the block being filled; a larger one gets blocks of its own.
const SMALL_BYTES = 256 * 1024;

// Whether a folder of the tree is still inside it. The index was made of real folders, and one swapped for a link since
// would lead out of what was offered.
const insideOf = (root: string): ((dir: string) => boolean) => {
    const known = new Map<string, boolean>();
    let real: string | undefined;
    return (dir) => {
        const seen = known.get(dir);
        if (seen !== undefined) {
            return seen;
        }
        let inside = false;
        try {
            real ??= realpathSync(root);
            const at = realpathSync(dir);
            inside = at === real || at.startsWith(`${real}${sep}`);
        } catch {
            // gone since: its files are reported as gone.
        }
        known.set(dir, inside);
        return inside;
    };
};

const readInto = (fd: number, into: Buffer, at: number, length: number, position: number): number => {
    let read = 0;
    while (read < length) {
        const got = readSync(fd, into, at + read, length - read, position + read);
        if (got === 0) {
            break;
        }
        read += got;
    }
    return read;
};

const GONE: ReadonlySet<string> = new Set(["ENOENT", "ENOTDIR", "ELOOP"]);

const failureFlag = (error: unknown): number => (GONE.has(String((error as NodeJS.ErrnoException).code)) ? RECORD.gone : RECORD.unreadable);

/**
 * The blocks that carry `files`, in order. `root` is the tree: a folder, or the one file itself. One block's memory is used
 * for all of them, so a block is read before the next is asked for.
 */
export function* blocksOf(root: string, files: readonly FileToSend[]): Generator<Block, void> {
    const inside = insideOf(root);
    const block = Buffer.allocUnsafeSlow(BLOCK_BYTES);
    let filled = 0;
    let packed = 0;
    const flushed = function* (): Generator<Block, void> {
        if (filled > 0) {
            yield { bytes: block.subarray(0, filled), packed: packed > filled / 2 };
            filled = 0;
            packed = 0;
        }
    };
    const ended = function* (n: number, flags: number): Generator<Block, void> {
        if (filled + RECORD_HEAD_BYTES > BLOCK_BYTES) {
            yield* flushed();
        }
        writeRecordHead(block, filled, { n, flags: RECORD.end | flags, length: 0, size: 0, mtime: 0 });
        filled += RECORD_HEAD_BYTES;
    };
    for (const file of files) {
        const path = file.path === "" ? root : join(root, file.path);
        if (file.path !== "" && !inside(dirname(path))) {
            yield* ended(file.n, RECORD.gone);
            continue;
        }
        let fd: number;
        try {
            fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        } catch (error) {
            yield* ended(file.n, failureFlag(error));
            continue;
        }
        try {
            const before = fstatSync(fd);
            if (!before.isFile()) {
                yield* ended(file.n, RECORD.gone);
                continue;
            }
            const start = file.from ?? 0;
            const wanted = file.length ?? Math.max(before.size - start, 0);
            const dense = alreadyCompressed(path);
            if (wanted <= SMALL_BYTES && filled + RECORD_HEAD_BYTES + wanted > BLOCK_BYTES) {
                yield* flushed();
            }
            let done = 0;
            for (;;) {
                if (wanted > SMALL_BYTES || filled + RECORD_HEAD_BYTES >= BLOCK_BYTES) {
                    yield* flushed();
                }
                const at = filled + RECORD_HEAD_BYTES;
                const ask = Math.min(wanted - done, BLOCK_BYTES - at);
                const got = readInto(fd, block, at, ask, start + done);
                done += got;
                const last = done >= wanted || got < ask;
                let head = { n: file.n, flags: 0, length: got, size: 0, mtime: 0 };
                if (last) {
                    const after = fstatSync(fd);
                    const settled = after.size === before.size && after.mtimeMs === before.mtimeMs && done === wanted;
                    head = { ...head, flags: RECORD.end | (settled ? 0 : RECORD.unsettled), size: after.size, mtime: wholeMs(after.mtimeMs) };
                }
                writeRecordHead(block, filled, head);
                filled = at + got;
                packed += dense ? got : 0;
                if (last) {
                    break;
                }
            }
        } catch {
            // the disk's own trouble half way through a file.
            yield* ended(file.n, RECORD.unreadable);
        } finally {
            closeSync(fd);
        }
    }
    yield* flushed();
}
