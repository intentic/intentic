import { mkdir, stat } from "node:fs/promises";
import { dirname } from "node:path";
import { Readable } from "node:stream";
import { errnoCode } from "@intentic/base/errors";
import { extract, type Header } from "tar-stream";
import { drain, extractAll, memberPath } from "../../../store/tar-extract.js";
import { resolveWorkspacePath } from "../workspace-files-paths.js";
import { MAX_UPLOAD_BYTES, writeStreamCounted } from "../workspace-files-upload.js";
import { setWorkspaceMtime } from "../workspace-files.js";
import { nodeStream } from "@intentic/base/web-stream";

// A tar entry whose path escapes /work, as spelled or through a symlinked folder, aborts the whole extraction with 400.
export class PathEscapeError extends Error {
    constructor() {
        super("invalid path");
    }
}

// True when path exists and is a directory, false otherwise.
const isDirectory = async (path: string): Promise<boolean> => {
    try {
        return (await stat(path)).isDirectory();
    } catch {
        return false;
    }
};

// Streams a tar archive into /work under the same escape and byte-budget guards as single-file upload.
export const extractTarToWorkspace = async (root: string, body: ReadableStream<Uint8Array>, limit = MAX_UPLOAD_BYTES): Promise<void> => {
    const ex = extract();
    let remaining = limit;

    const handleEntry = async (header: Header, stream: Readable): Promise<void> => {
        const relPath = memberPath(header.name);
        // The archive's own root (`./`) is /work itself, already there.
        if (relPath === "") {
            await drain(stream);
            return;
        }
        // Asked on disk as well as lexically: an entry under a folder already in /work that links elsewhere would
        // otherwise be written wherever that link points.
        const resolved = relPath === undefined ? ({ kind: "outside" } as const) : await resolveWorkspacePath(root, relPath);
        if (resolved.kind === "outside") {
            throw new PathEscapeError();
        }
        // Skips writes into the daemon's private state instead of aborting the whole extraction.
        if (resolved.kind === "controlPlane") {
            await drain(stream);
            return;
        }
        const target = resolved.path;
        if (header.type !== "file") {
            if (header.type === "directory") {
                await mkdir(target, { recursive: true });
            }
            await drain(stream);
            return;
        }
        // A file entry whose path is already a directory is a symlink alias; skip it, don't fail the upload.
        if (await isDirectory(target)) {
            console.warn(`Skipping ${header.name}: a directory already exists there (symlink alias in the drop)`);
            await drain(stream);
            return;
        }
        // Skips the entry when a parent segment is already a file (ENOTDIR) or the parent itself is (EEXIST).
        try {
            await mkdir(dirname(target), { recursive: true });
        } catch (error) {
            const code = errnoCode(error);
            if (code !== "ENOTDIR" && code !== "EEXIST") {
                throw error;
            }
            console.warn(`Skipping ${header.name}: a parent path is already a file (symlink alias in the drop)`);
            await drain(stream);
            return;
        }
        remaining -= await writeStreamCounted(stream, target, () => remaining);
        // Preserves the entry's mtime; re-upload skip-by-size+mtime depends on it.
        if (header.mtime !== undefined) {
            await setWorkspaceMtime(target, header.mtime.getTime());
        }
    };

    const source = Readable.fromWeb(nodeStream(body));
    // Decoder errors surface unchanged; a workspace upload promises no particular archive format.
    await extractAll(source, ex, handleEntry);
};
