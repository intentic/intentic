import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { serialLock } from "@intentic/base/async";
import { gitBytes } from "@intentic/base/git";

// Object bytes for a review's sides, read from one long-lived `git cat-file --batch-command` per repository instead
// of a process per blob: a 400-row review reads up to 800 of them. Only names that can never move are read this way (a
// blob id, or a path in a named commit): an index or HEAD spec would be answered from the state the reader started
// with, so it keeps a process of its own.

// A reader idle this long ends; the next read starts another.
const IDLE_MS = 30_000;

const IMMUTABLE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})(?::.+)?$/u;

type Reply =
    | { readonly missing: true }
    | { readonly missing: false; readonly oid: string; readonly type: string; readonly size: number; readonly content?: Buffer };

/** An object's size, and its bytes unless it is over the cap it was asked with. */
export interface SizedObject {
    readonly type: string;
    readonly size: number;
    readonly content?: Buffer;
}

// One repository's reader: commands go one at a time, each answered before the next is written.
class BatchReader {
    private readonly child: ChildProcessWithoutNullStreams;
    private buffered: Buffer = Buffer.alloc(0);
    private waiting: { readonly contents: boolean; readonly resolve: (reply: Reply) => void; readonly reject: (error: Error) => void } | undefined;
    private readonly serially = serialLock();
    private idle: ReturnType<typeof setTimeout> | undefined;
    ended = false;

    constructor(dir: string, onEnd: (reader: BatchReader) => void) {
        this.child = spawn("git", ["-C", dir, "cat-file", "--batch-command"], { stdio: ["pipe", "pipe", "pipe"] });
        this.child.stdout.on("data", (chunk: Buffer) => {
            this.buffered = this.buffered.length === 0 ? chunk : Buffer.concat([this.buffered, chunk]);
            this.pump();
        });
        const end = (why: Error): void => {
            this.ended = true;
            clearTimeout(this.idle);
            this.waiting?.reject(why);
            this.waiting = undefined;
            onEnd(this);
        };
        this.child.on("error", end);
        // A git that died takes no more commands: the write fails here, and unheard would end the daemon.
        this.child.stdin.on("error", end);
        this.child.on("exit", () => end(new Error("the blob reader exited")));
        // Its own diagnostics are git's to keep; a reader that is failing shows as rejected reads.
        this.child.stderr.resume();
    }

    // Size first, so an object over `maxBytes` is refused before any of it is buffered.
    read(spec: string, maxBytes: number): Promise<SizedObject | undefined> {
        return this.serially(async () => {
            clearTimeout(this.idle);
            try {
                const info = await this.command(`info ${spec}`, false);
                if (info.missing) {
                    return undefined;
                }
                const { type, size } = info;
                if (size > maxBytes) {
                    return { type, size };
                }
                const contents = await this.command(`contents ${info.oid}`, true);
                return contents.missing || contents.content === undefined ? undefined : { type, size, content: contents.content };
            } finally {
                this.idle = setTimeout(() => {
                    this.close();
                }, IDLE_MS);
                this.idle.unref();
            }
        });
    }

    close(): void {
        clearTimeout(this.idle);
        // Before the exit is seen, so a read in between starts a reader rather than writing to a closed one.
        this.ended = true;
        this.child.stdin.end();
    }

    private command(line: string, contents: boolean): Promise<Reply> {
        return new Promise((resolve, reject) => {
            if (this.ended) {
                reject(new Error("the blob reader has ended"));
                return;
            }
            this.waiting = { contents, resolve, reject };
            this.child.stdin.write(`${line}\n`);
            this.pump();
        });
    }

    // Answers the waiting command once its whole reply has arrived: a header line, then for contents that many bytes and
    // a newline.
    private pump(): void {
        const waiting = this.waiting;
        const newline = this.buffered.indexOf(0x0a);
        if (waiting === undefined || newline === -1) {
            return;
        }
        const header = this.buffered.subarray(0, newline).toString("utf8");
        if (header.endsWith(" missing") || header.endsWith(" ambiguous")) {
            this.answer(newline + 1, { missing: true });
            return;
        }
        const [oid = "", type = "", size = "0"] = header.split(" ");
        const bytes = Number(size);
        if (!waiting.contents) {
            this.answer(newline + 1, { missing: false, oid, type, size: bytes });
            return;
        }
        if (this.buffered.length < newline + 1 + bytes + 1) {
            return;
        }
        // Copied out, since a view would pin every chunk it was cut from.
        const content = Buffer.from(this.buffered.subarray(newline + 1, newline + 1 + bytes));
        this.answer(newline + 1 + bytes + 1, { missing: false, oid, type, size: bytes, content });
    }

    // Hands the waiting command its reply, which took `used` bytes off the front.
    private answer(used: number, reply: Reply): void {
        this.buffered = this.buffered.subarray(used);
        const waiting = this.waiting;
        this.waiting = undefined;
        waiting?.resolve(reply);
    }
}

const readers = new Map<string, BatchReader>();

// The repository's long-lived reader, started by the first read that needs it.
const residentReader = (dir: string): BatchReader => {
    const standing = readers.get(dir);
    if (standing !== undefined && !standing.ended) {
        return standing;
    }
    const reader = new BatchReader(dir, (ended) => {
        if (readers.get(dir) === ended) {
            readers.delete(dir);
        }
    });
    readers.set(dir, reader);
    return reader;
};

// The object at `spec` in the repository at `dir`, or undefined when it is missing or larger than `maxBytes`.
export const readObject = async (dir: string, spec: string, maxBytes: number): Promise<Buffer | undefined> => {
    if (!IMMUTABLE.test(spec)) {
        // an object git cannot produce reads as missing, which is this reader's contract.
        return gitBytes(dir, ["cat-file", "-p", spec], maxBytes).catch(() => undefined);
    }
    // an object git cannot produce reads as missing, which is this reader's contract.
    return (await residentReader(dir).read(spec, maxBytes).catch(() => undefined))?.content;
};

/** Reads objects by any spec for as long as one request lasts, an index entry or a branch's file among them. */
export type ObjectReads = (spec: string, maxBytes: number) => Promise<SizedObject | undefined>;

// One request's reads. A name that never moves goes to the resident reader; any other to a reader started for this
// request and ended with it, so it is answered from the index and refs as they stand now, at one process however many
// files the request is about.
export const withObjectReads = async <T>(dir: string, run: (read: ObjectReads) => Promise<T>): Promise<T> => {
    let own: BatchReader | undefined;
    try {
        return await run(async (spec, maxBytes) => {
            // The protocol is a line a command, so a path holding a newline has no spelling in it.
            if (spec.includes("\n")) {
                const content = await gitBytes(dir, ["cat-file", "blob", spec], maxBytes).catch(() => undefined);
                return content === undefined ? undefined : { type: "blob", size: content.length, content };
            }
            // an object git cannot produce reads as missing, which is this reader's contract.
            const reader = IMMUTABLE.test(spec) ? residentReader(dir) : (own ??= new BatchReader(dir, () => undefined));
            return reader.read(spec, maxBytes).catch(() => undefined);
        });
    } finally {
        own?.close();
    }
};
