import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { type FileHandle, lstat, open, readdir } from "node:fs/promises";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { isTmpOutput, type RunnerFileFrame } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";

/* THE OUTPUTS AN OFFLOADED LINE HANDS BACK WHOLE (RunnerCommand `outputs`): what a build or a render made that its caller
   needs here, which the patch never carries because git ignores it (`target/debug/integra`, a directory of frames under
   /tmp). Each file goes as `file` frames before the exit: gzip members of one MiB of it each, then its size, mode and
   sha256, so the caller writes it beside its destination, checks it, and moves it in place. A file the caller already
   holds byte for byte (`have`) is said, not sent: a test binary rebuilt from unchanged sources costs one hash. What goes
   back is planned before the first frame, so a parent that lost its socket mid-file reads on from the piece it was at. */

// One frame's worth of a file before compression; with base64 and the link's own deflate, well under any frame limit.
const PIECE_BYTES = 1024 * 1024;
// Past this much in all, the rest stays on the runner and is named in the exit: a wrong glob over a target directory
// would otherwise stream tens of gigabytes through the parent.
const OUTPUTS_CEILING_BYTES = 8 * 1024 ** 3;
// A directory output is a set of files, not a tree to mirror: past this many it was the wrong directory.
const MAX_FILES = 20_000;

export interface OutputFile {
    // As the caller names it: the declared output, or a file under a declared directory joined to it.
    readonly path: string;
    readonly absolute: string;
    readonly size: number;
    readonly mode: number;
}

// Where a declared output lives on this runner: in the line's tree, or the runner's own /tmp.
const outputLocation = (tree: string, path: string): string => (isTmpOutput(path) ? path : join(tree, path));

// Every regular file under a directory, symlinks not followed (one could point anywhere on the runner).
const filesUnder = async (absolute: string, path: string, into: OutputFile[]): Promise<void> => {
    for (const entry of await readdir(absolute, { withFileTypes: true })) {
        if (into.length >= MAX_FILES) {
            return;
        }
        const childAbsolute = join(absolute, entry.name);
        const childPath = `${path.replace(/\/+$/u, "")}/${entry.name}`;
        if (entry.isDirectory()) {
            await filesUnder(childAbsolute, childPath, into);
        } else if (entry.isFile()) {
            const info = await lstat(childAbsolute);
            into.push({ path: childPath, absolute: childAbsolute, size: info.size, mode: info.mode & 0o777 });
        }
    }
};

/** The files the declared outputs name, and the outputs the line never made. */
export const expandOutputs = async (tree: string, outputs: readonly string[]): Promise<{ files: OutputFile[]; missing: string[] }> => {
    const files: OutputFile[] = [];
    const missing: string[] = [];
    for (const path of outputs) {
        const absolute = outputLocation(tree, path);
        // allow(silent-catch): an output the line never made is exactly what `missing` reports
        const info = await lstat(absolute).catch(() => undefined);
        if (info === undefined) {
            missing.push(path);
        } else if (info.isDirectory()) {
            await filesUnder(absolute, path, files);
        } else if (info.isFile()) {
            files.push({ path, absolute, size: info.size, mode: info.mode & 0o777 });
        } else {
            missing.push(path);
        }
    }
    return { files, missing };
};

// A read stream opened without an encoding yields Buffers; Node types its iterator `any`, so this narrows rather than casts.
const asBytes = (chunk: Buffer | string): Buffer => (Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));

const sha256Of = async (absolute: string): Promise<string> => {
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(absolute, { highWaterMark: PIECE_BYTES })) {
        hash.update(asBytes(chunk));
    }
    return hash.digest("hex");
};

// One output in the order it goes back, and how: said (`same`), or sent as `pieces` pieces and then its end.
export type OutputSend = { readonly file: OutputFile; readonly same: true } | { readonly file: OutputFile; readonly same: false; readonly pieces: number };

export interface OutputPlan {
    readonly sends: readonly OutputSend[];
    // The outputs left behind for the ceiling.
    readonly tooBig: readonly string[];
    // How many frames the sends make in all.
    readonly frames: number;
}

export const NO_OUTPUTS: OutputPlan = { sends: [], tooBig: [], frames: 0 };

const framesOf = (send: OutputSend): number => (send.same ? 1 : send.pieces + 1);

/**
 * Which of `files` go back and how, decided before the first frame is sent, so every frame of them has a number: a
 * parent whose socket dropped mid-file reads on from the piece it was at (offload/held-commands.ts).
 */
export const planOutputs = async (
    files: readonly OutputFile[],
    have: Readonly<Record<string, string>>,
    signal: AbortSignal,
    ceiling: number = OUTPUTS_CEILING_BYTES,
): Promise<OutputPlan> => {
    const sends: OutputSend[] = [];
    const tooBig: string[] = [];
    let sent = 0;
    let frames = 0;
    for (const file of files) {
        if (signal.aborted) {
            break;
        }
        const known = have[file.path];
        // allow(silent-catch): a file that cannot be hashed is sent, and its reading says whether it can be read at all
        if (known !== undefined && (await sha256Of(file.absolute).catch(() => undefined)) === known) {
            sends.push({ file, same: true });
            frames += 1;
            continue;
        }
        if (sent + file.size > ceiling) {
            tooBig.push(file.path);
            continue;
        }
        const pieces = Math.ceil(file.size / PIECE_BYTES);
        sends.push({ file, same: false, pieces });
        frames += pieces + 1;
        sent += file.size;
    }
    return { sends, tooBig, frames };
};

// Piece `index` of an open file: PIECE_BYTES from where it starts, fewer only at the file's end.
const readPiece = async (handle: FileHandle, index: number): Promise<Buffer> => {
    const piece = Buffer.allocUnsafe(PIECE_BYTES);
    let filled = 0;
    while (filled < PIECE_BYTES) {
        const { bytesRead } = await handle.read(piece, filled, PIECE_BYTES - filled, index * PIECE_BYTES + filled);
        if (bytesRead === 0) {
            break;
        }
        filled += bytesRead;
    }
    return piece.subarray(0, filled);
};

// A sent file's frames from its piece `from` on, the pieces before it read for the hash its end carries. A file that
// cannot be read stands as frames carrying nothing, which the caller reads as not delivered, so every later frame keeps
// its number.
async function* sendFrames(send: Extract<OutputSend, { same: false }>, from: number, signal: AbortSignal): AsyncGenerator<RunnerFileFrame> {
    const { file, pieces } = send;
    const hash = createHash("sha256");
    let size = 0;
    let index = 0;
    let handle: FileHandle | undefined;
    try {
        handle = await open(file.absolute, "r");
        for (; index < pieces; index += 1) {
            if (signal.aborted) {
                return;
            }
            const piece = await readPiece(handle, index);
            hash.update(piece);
            size += piece.length;
            if (index >= from) {
                yield { kind: "file", path: file.path, data: gzipSync(piece, { level: 1 }).toString("base64") };
            }
        }
    } catch {
        // allow(silent-catch): an output that cannot be read is reported by the caller as not delivered
        for (let slot = Math.max(index, from); slot <= pieces; slot += 1) {
            yield { kind: "file", path: file.path };
        }
        return;
    } finally {
        await handle?.close();
    }
    yield { kind: "file", path: file.path, end: { size, mode: file.mode, sha256: hash.digest("hex") } };
}

/**
 * The frames that hand the planned outputs back from frame `from` of them on, read as they go, so a slow link holds the
 * runner's reading rather than its memory.
 */
export async function* planFrames(plan: OutputPlan, from: number, signal: AbortSignal): AsyncGenerator<RunnerFileFrame> {
    let start = 0;
    for (const send of plan.sends) {
        const count = framesOf(send);
        if (from < start + count) {
            if (signal.aborted) {
                return;
            }
            if (send.same) {
                yield { kind: "file", path: send.file.path, same: true };
            } else {
                yield* sendFrames(send, Math.max(0, from - start), signal);
            }
        }
        start += count;
    }
}
