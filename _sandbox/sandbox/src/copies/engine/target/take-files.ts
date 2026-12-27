import { closeSync, constants, fchmodSync, futimesSync, openSync, writeSync } from "node:fs";
import { join } from "node:path";
import { StreamBrokenError } from "../wire/frames.js";
import { readRecordHead, RECORD, RECORD_HEAD_BYTES, type RecordHead } from "../wire/records.js";

// Files written where they are staged as their contents arrive, on a copy thread (threads/copy-worker.ts). A file gets the
// time its index names only once all of it is written, which is how a copy that was cut short knows later what it has
// (stage.ts).

export interface FileToTake {
    readonly n: number;
    // Below the staged tree; empty when the tree is this one file. Checked when the index was read (tree-index.ts).
    readonly path: string;
    readonly size: number;
    readonly mtime: number;
    readonly mode: number;
    readonly from?: number;
    readonly length?: number;
}

// A file that did not come as its index says: gone or unreadable over there, written to while it was read, or another
// size or time than when the index was made (`changed`, whole all the same).
export interface OddFile {
    readonly n: number;
    readonly how: "gone" | "unreadable" | "unsettled" | "changed";
    readonly size: number;
    readonly mtime: number;
}

export interface FilesTaker {
    // One frame's records.
    readonly write: (body: Buffer) => void;
    // Every file was answered for; what was odd about some. Throws when one was left out.
    readonly end: () => readonly OddFile[];
    readonly close: () => void;
    readonly bytes: () => number;
    readonly files: () => number;
}

const FLAGS = constants.O_CREAT | constants.O_WRONLY | constants.O_NOFOLLOW;

const howOf = (head: RecordHead, file: FileToTake): OddFile["how"] | undefined => {
    if ((head.flags & RECORD.gone) !== 0) {
        return "gone";
    }
    if ((head.flags & RECORD.unreadable) !== 0) {
        return "unreadable";
    }
    if ((head.flags & RECORD.unsettled) !== 0) {
        return "unsettled";
    }
    return head.size === file.size && head.mtime === file.mtime ? undefined : "changed";
};

export const filesTaker = (root: string, files: readonly FileToTake[]): FilesTaker => {
    const waiting = new Map(files.map((file) => [file.n, file]));
    const umask = process.umask();
    const odd: OddFile[] = [];
    let open: { readonly file: FileToTake; readonly fd: number; written: number } | undefined;
    let bytes = 0;
    let taken = 0;
    const close = (): void => {
        if (open !== undefined) {
            closeSync(open.fd);
            open = undefined;
        }
    };
    const opened = (n: number): NonNullable<typeof open> => {
        if (open !== undefined) {
            // One file at a time: records of another before this one's end are nothing the sender makes.
            if (open.file.n !== n) {
                throw new StreamBrokenError("forged");
            }
            return open;
        }
        const file = waiting.get(n);
        if (file === undefined) {
            throw new StreamBrokenError("forged");
        }
        const path = file.path === "" ? root : join(root, file.path);
        const fd = openSync(path, file.from === undefined ? FLAGS | constants.O_TRUNC : FLAGS, file.mode);
        open = { file, fd, written: 0 };
        if ((file.mode & umask) !== 0) {
            fchmodSync(fd, file.mode);
        }
        return open;
    };
    const whole = (head: RecordHead): void => {
        const missing = (head.flags & (RECORD.gone | RECORD.unreadable)) !== 0;
        const file = missing && open === undefined ? waiting.get(head.n) : opened(head.n).file;
        if (file === undefined) {
            throw new StreamBrokenError("forged");
        }
        const how = howOf(head, file);
        if (how !== undefined) {
            odd.push({ n: head.n, how, size: head.size, mtime: head.mtime });
        } else if (file.from === undefined && open !== undefined) {
            futimesSync(open.fd, file.mtime / 1000, file.mtime / 1000);
        }
        waiting.delete(head.n);
        taken += 1;
        close();
    };
    return {
        write: (body) => {
            let at = 0;
            while (at < body.length) {
                const head = readRecordHead(body, at);
                at += RECORD_HEAD_BYTES;
                if (head === undefined || at + head.length > body.length) {
                    throw new StreamBrokenError("forged");
                }
                if (head.length > 0) {
                    const into = opened(head.n);
                    if (into.file.length !== undefined && into.written + head.length > into.file.length) {
                        throw new StreamBrokenError("forged");
                    }
                    let written = 0;
                    while (written < head.length) {
                        written += writeSync(into.fd, body, at + written, head.length - written, (into.file.from ?? 0) + into.written + written);
                    }
                    into.written += head.length;
                    bytes += head.length;
                    at += head.length;
                }
                if ((head.flags & RECORD.end) !== 0) {
                    whole(head);
                }
            }
        },
        end: () => {
            if (waiting.size > 0) {
                throw new StreamBrokenError("forged");
            }
            return odd;
        },
        close,
        bytes: () => bytes,
        files: () => taken,
    };
};
