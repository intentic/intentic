import { errnoCode } from "@intentic/base/errors";
import { runBoundedBytes } from "@intentic/base/process";
import { extract, type Header } from "tar-stream";
import { dockerFailure } from "./stacks.js";

// Docker copies to stdout as a tar, even for one regular file. Stream it straight to the reader. The bounded runner
// keeps stderr for a failure but no second copy of the archive, and a reader that has enough stops the process.
export type CopyArchive = (args: readonly string[], timeoutMs: number, signal: AbortSignal, write: (chunk: Buffer) => void) => Promise<void>;
export const dockerArchive: CopyArchive = async (args, timeoutMs, signal, write) => {
    const result = await runBoundedBytes("docker", args, {
        timeoutMs,
        signal,
        maxStdoutBytes: 0,
        onSpawn: (child) => child.stdout?.on("data", write),
    });
    if (result.exitCode !== 0 && !signal.aborted) {
        const stderr = result.spawnError?.message ?? result.stderr.text;
        const spawnCode = errnoCode(result.spawnError);
        throw new Error(dockerFailure("docker cp", { status: result.exitCode, stdout: "", stderr, ...(spawnCode === undefined ? {} : { spawnCode }) }, timeoutMs));
    }
};

const MAX_ARCHIVE_BYTES = 64 * 1024 * 1024;

interface ArchiveReader {
    // False ends the copy early, e.g. after the 1001st child. Directory reads have no data callback.
    readonly header: (header: Header) => boolean;
    readonly data?: (chunk: Buffer) => boolean;
}

// Returns whether the read stopped early. tar-stream handles Docker's PAX long names and links, and skips padding
// between entries. No member is ever extracted onto the computer's filesystem.
export const readArchive = async (copy: CopyArchive, id: string, path: string, timeoutMs: number, reader: ArchiveReader): Promise<boolean> => {
    const tar = extract();
    const stop = new AbortController();
    let left = MAX_ARCHIVE_BYTES;
    let capped = false;
    const writing = copy(["cp", `${id}:${path}`, "-"], timeoutMs, stop.signal, (chunk) => {
        if (stop.signal.aborted) {
            return;
        }
        tar.write(chunk.subarray(0, left));
        left -= chunk.length;
        if (left < 0) {
            capped = true;
            stop.abort();
        }
    }).then(
        () => tar.end(Buffer.alloc(0)),
        (error: Error) => tar.destroy(error),
    );
    try {
        for await (const source of tar) {
            if (!reader.header(source.header)) {
                return true;
            }
            for await (const chunk of source) {
                if (reader.data !== undefined && Buffer.isBuffer(chunk) && !reader.data(chunk)) {
                    return true;
                }
            }
        }
        return capped;
    } catch (error) {
        // The cap may fall in a file's body or a partial header. The complete headers before it still count.
        if (capped) {
            return true;
        }
        throw error;
    } finally {
        stop.abort();
        tar.destroy();
        await writing;
    }
};
