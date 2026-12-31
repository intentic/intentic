import { createWriteStream, mkdirSync, renameSync, statSync, type WriteStream } from "node:fs";
import { dirname } from "node:path";

// Each hosted process's own log file, the one its output went on when it was a process of the daemon's
// (processes/service-processes.ts), so the terminal that follows it reads on. Written without waiting: a slow disk
// holds back the log and nothing else.

// One rotation, as there.
const ROTATE_BYTES = 4 * 1_048_576;

interface Log {
    readonly path: string;
    readonly stream: WriteStream;
    bytes: number;
}

const sizeOf = (path: string): number => {
    try {
        return statSync(path).size;
    } catch {
        // no log yet
        return 0;
    }
};

export const createProgramLogs = (failed: (path: string, error: Error) => void): { readonly write: (path: string, text: string) => void; readonly end: () => void } => {
    const logs = new Map<string, Log>();
    const openAt = (path: string): Log => {
        mkdirSync(dirname(path), { recursive: true });
        if (sizeOf(path) > ROTATE_BYTES) {
            renameSync(path, `${path}.1`);
        }
        const stream = createWriteStream(path, { flags: "a" });
        stream.on("error", (error) => {
            logs.delete(path);
            failed(path, error);
        });
        const log = { path, stream, bytes: sizeOf(path) };
        logs.set(path, log);
        return log;
    };
    return {
        write: (path, text) => {
            try {
                let log = logs.get(path) ?? openAt(path);
                if (log.bytes > ROTATE_BYTES) {
                    log.stream.end();
                    log = openAt(path);
                }
                log.bytes += Buffer.byteLength(text);
                log.stream.write(text);
            } catch (error) {
                failed(path, error instanceof Error ? error : new Error(String(error)));
            }
        },
        end: () => {
            for (const { stream } of logs.values()) {
                stream.end();
            }
        },
    };
};
