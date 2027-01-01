import { constants, open } from "node:fs";
import { open as openFile } from "node:fs/promises";
import { Socket } from "node:net";

// A writer more than this far behind drops what it would write, rather than holding sound nobody reads.
const PIPE_BEHIND_BYTES = 1024 * 1024;

// One source's FIFO into the sandbox's audio server (audio-pulse.ts), written without ever blocking.
export interface PipeWriter {
    readonly write: (bytes: Uint8Array) => void;
    readonly close: () => void;
}

// A FIFO opened for writing without blocking (the server holds its read end), as a socket that never blocks the loop.
export const openPipe = (path: string): Promise<PipeWriter | undefined> =>
    new Promise((resolve) => {
        open(path, constants.O_WRONLY | constants.O_NONBLOCK, (error, fd) => {
            if (error !== null) {
                resolve(undefined);
                return;
            }
            const socket = new Socket({ fd, readable: false, writable: true });
            socket.on("error", () => socket.destroy());
            resolve({
                write: (bytes) => {
                    if (!socket.destroyed && socket.writableLength < PIPE_BEHIND_BYTES) {
                        socket.write(bytes);
                    }
                },
                close: () => socket.destroy(),
            });
        });
    });

/** What waits in a FIFO is thrown away, for whoever reads it next would take it for what is said now. */
export const emptyPipe = async (path: string): Promise<void> => {
    const file = await openFile(path, constants.O_RDONLY | constants.O_NONBLOCK).catch(() => undefined);
    if (file === undefined) {
        return;
    }
    const piece = Buffer.alloc(65_536);
    try {
        // As many pieces as a FIFO can hold at most, so that one still written to ends too.
        for (let at = 0; at < 16 && (await file.read(piece, 0, piece.length)).bytesRead > 0; at += 1) {}
    } catch {
        // EAGAIN: nothing is left.
    } finally {
        await file.close();
    }
};
