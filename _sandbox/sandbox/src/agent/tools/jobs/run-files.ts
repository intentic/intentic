import { closeSync, constants, fstatSync, openSync, readSync, renameSync, writeSync } from "node:fs";
import { mkdtemp, open } from "node:fs/promises";
import { join } from "node:path";

// The daemon's own reads and writes in a run's capture dir. For a fenced turn that dir is in the turn's own temp dir
// (conversations/worktrees/turn-sandbox.ts), and the sandbox's user owns whatever root owns there: any name in it may be
// a link planted to turn the daemon's write into a write over a file root keeps (a JSON line with the agent's own
// command in it, written over a shell's rc file, is a command root runs), or its read into a read of a file the fence
// hides, handed back to the agent as its job's output. So every such file is reached through the directory as opened,
// which cannot itself be a link, and never by following a link at its own name. Nothing here throws on a planted link
// any differently from a missing file: both are a dir the run no longer answers for.

// The directory as opened: a link standing in for it is refused, and once open, renaming or replacing it changes nothing
// for the paths below, which walk the open descriptor rather than the name.
const withDir = <T>(dir: string, use: (at: (name: string) => string) => T): T => {
    const fd = openSync(dir, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    try {
        return use((name) => `/proc/self/fd/${String(fd)}/${name}`);
    } finally {
        closeSync(fd);
    }
};

const writeInDir = (at: (name: string) => string, name: string, content: string, flags: number): void => {
    const fd = openSync(at(name), constants.O_WRONLY | constants.O_CREAT | constants.O_NOFOLLOW | flags, 0o600);
    try {
        writeSync(fd, content);
    } finally {
        closeSync(fd);
    }
};

const writeWith = (dir: string, name: string, content: string, flags: number): void =>
    withDir(dir, (at) => writeInDir(at, name, content, flags));

/** Writes `name` in `dir`, replacing what it held; never through a link. */
export const writeRunFile = (dir: string, name: string, content: string): void => writeWith(dir, name, content, constants.O_TRUNC);

/* A COMMAND'S FILES ARE MADE OFF THE EVENT LOOP. Every shell command an agent runs makes a directory and four to six files
   here, and a new file waits for the disk's journal: while a build kept the disk full, the daemon's one thread sat in
   that `mkdir` for up to 1.4 s at a time, over half of all it spent blocked in ten minutes of 2026-12-25, with every
   other agent's stream and every open window waiting behind it. */

/** A fresh private dir for one run under `root`. */
export const makeRunDir = (root: string): Promise<string> => mkdtemp(join(root, "intentic-run-"));

/** Writes several files in `dir` under one O_DIRECTORY|O_NOFOLLOW open, replacing what each held; never through a link. */
export const writeRunFiles = async (dir: string, files: readonly { readonly name: string; readonly content: string }[]): Promise<void> => {
    const opened = await open(dir, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    try {
        for (const { name, content } of files) {
            const file = await open(`/proc/self/fd/${String(opened.fd)}/${name}`, constants.O_WRONLY | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_TRUNC, 0o600);
            try {
                await file.writeFile(content);
            } finally {
                await file.close();
            }
        }
    } finally {
        await opened.close();
    }
};

/** Appends to `name` in `dir`, creating it; never through a link. */
export const appendRunFile = (dir: string, name: string, content: string): void => writeWith(dir, name, content, constants.O_APPEND);

/** Renames within `dir`; a rename replaces a link at the target rather than following it. */
export const renameRunFile = (dir: string, from: string, to: string): void => withDir(dir, (at) => renameSync(at(from), at(to)));

/** Part of a file, read from an offset, and how long the whole file was then. */
export interface FileRange {
    readonly data: Buffer;
    readonly size: number;
}

/** At most `bytes` of `name` in `dir` from byte `offset` on, with the file's whole size; never through a link. */
export const readRunFileAt = (dir: string, name: string, offset: number, bytes: number): FileRange =>
    withDir(dir, (at) => {
        const fd = openSync(at(name), constants.O_RDONLY | constants.O_NOFOLLOW);
        try {
            return readFrom(fd, offset, bytes);
        } finally {
            closeSync(fd);
        }
    });

/** The same read of a file the job's processes write to outside its dir (job-redirects.ts), which is theirs, not planted. */
export const readFileAt = (path: string, offset: number, bytes: number): FileRange => {
    const fd = openSync(path, constants.O_RDONLY);
    try {
        return readFrom(fd, offset, bytes);
    } finally {
        closeSync(fd);
    }
};

const readFrom = (fd: number, offset: number, bytes: number): FileRange => {
    const { size } = fstatSync(fd);
    const start = Math.min(Math.max(0, offset), size);
    const buffer = Buffer.alloc(Math.max(0, Math.min(size - start, bytes)));
    const read = readSync(fd, buffer, 0, buffer.length, start);
    return { data: buffer.subarray(0, read), size };
};

/** `name` in `dir` and when it last changed, or its last `bytes` only; never through a link. */
export const readRunFile = (dir: string, name: string, bytes = Number.POSITIVE_INFINITY): { readonly text: string; readonly mtimeMs: number } =>
    withDir(dir, (at) => {
        const fd = openSync(at(name), constants.O_RDONLY | constants.O_NOFOLLOW);
        try {
            const { size, mtimeMs } = fstatSync(fd);
            const length = Math.min(size, bytes);
            const buffer = Buffer.alloc(length);
            const read = readSync(fd, buffer, 0, length, size - length);
            return { text: buffer.subarray(0, read).toString("utf8"), mtimeMs };
        } finally {
            closeSync(fd);
        }
    });
