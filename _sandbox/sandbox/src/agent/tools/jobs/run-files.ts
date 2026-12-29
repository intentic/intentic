import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, renameSync, rmSync, writeSync } from "node:fs";
import { mkdir, mkdtemp, open } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { sandboxPathOf } from "../../../conversations/worktrees/sandbox-dirs.js";

// The daemon's own reads and writes in a run's capture dir. For a fenced turn that dir is in the turn's own temp dir
// (conversations/worktrees/turn-sandbox.ts), and the sandbox's user owns whatever root owns there: any name in it may be
// a link planted to turn the daemon's write into a write over a file root keeps (a JSON line with the agent's own
// command in it, written over a shell's rc file, is a command root runs), or its read into a read of a file the fence
// hides, handed back to the agent as its job's output. So every such file is reached through the directory as opened,
// which cannot itself be a link, and never by following a link at its own name. Nothing here throws on a planted link
// any differently from a missing file: both are a dir the run no longer answers for.

/* A JAIL'S OWN TEMP DIR IS WALKED, NOT NAMED (2026-12-29). O_NOFOLLOW refuses a link at the last name of a path only, and
   inside a jail the names above it are the agent's too: with its temp dir swapped for a link, the daemon would open the
   same job dir name in whatever dir the link names, another conversation's jail among them. The jail's own dir is a mount
   point in there, which nothing inside can replace, so it is opened by name and each name below it from the one before,
   none through a link. And every file is opened without waiting and used only when it is a regular one: a pipe planted
   where a status belongs would otherwise hold the daemon's one thread until somebody wrote to it. */
const DIR_FLAGS = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
const FILE_FLAGS = constants.O_NOFOLLOW | constants.O_NONBLOCK;

const below = (fd: number, name: string): string => {
    if (name === ".." || name === ".") {
        throw new Error(`a run's path may not hold "${name}"`);
    }
    return `/proc/self/fd/${String(fd)}/${name}`;
};

const openDir = (dir: string): number => {
    const jailed = sandboxPathOf(dir);
    let fd = openSync(jailed?.sandbox ?? dir, DIR_FLAGS);
    for (const name of jailed?.below ?? []) {
        try {
            const next = openSync(below(fd, name), DIR_FLAGS);
            closeSync(fd);
            fd = next;
        } catch (error) {
            closeSync(fd);
            throw error;
        }
    }
    return fd;
};

const openDirAsync = async (dir: string) => {
    const jailed = sandboxPathOf(dir);
    let opened = await open(jailed?.sandbox ?? dir, DIR_FLAGS);
    for (const name of jailed?.below ?? []) {
        try {
            const next = await open(below(opened.fd, name), DIR_FLAGS);
            await opened.close();
            opened = next;
        } catch (error) {
            await opened.close();
            throw error;
        }
    }
    return opened;
};

// The directory as opened: a link standing in for it is refused, and once open, renaming or replacing it changes nothing
// for the paths below, which walk the open descriptor rather than the name.
const withDir = <T>(dir: string, use: (at: (name: string) => string) => T): T => {
    const fd = openDir(dir);
    try {
        return use((name) => `/proc/self/fd/${String(fd)}/${name}`);
    } finally {
        closeSync(fd);
    }
};

// One regular file as opened: a pipe, a device or a directory at its name is refused like a link.
const withFile = <T>(path: string, flags: number, use: (fd: number) => T): T => {
    const fd = openSync(path, FILE_FLAGS | flags, 0o600);
    try {
        // allow(daemon-sync-io): of a descriptor already open, which is answered from memory
        if (!fstatSync(fd).isFile()) {
            throw new Error("not a regular file");
        }
        return use(fd);
    } finally {
        closeSync(fd);
    }
};

const writeInDir = (at: (name: string) => string, name: string, content: string, flags: number): void =>
    withFile(at(name), constants.O_WRONLY | constants.O_CREAT | flags, (fd) => void writeSync(fd, content));

const writeWith = (dir: string, name: string, content: string, flags: number): void =>
    withDir(dir, (at) => writeInDir(at, name, content, flags));

/** Writes `name` in `dir`, replacing what it held; never through a link. */
export const writeRunFile = (dir: string, name: string, content: string): void => writeWith(dir, name, content, constants.O_TRUNC);

/* A COMMAND'S FILES ARE MADE OFF THE EVENT LOOP. Every shell command an agent runs makes a directory and four to six files
   here, and a new file waits for the disk's journal: while a build kept the disk full, the daemon's one thread sat in
   that `mkdir` for up to 1.4 s at a time, over half of all it spent blocked in ten minutes of 2026-12-25, with every
   other agent's stream and every open window waiting behind it. */

/** A fresh private dir for one run under `root`. */
export const makeRunDir = async (root: string): Promise<string> => {
    if (sandboxPathOf(root) === undefined) {
        return mkdtemp(join(root, "intentic-run-"));
    }
    const opened = await openDirAsync(root);
    try {
        return join(root, basename(await mkdtemp(below(opened.fd, "intentic-run-"))));
    } finally {
        await opened.close();
    }
};

/** Makes the private dir a background job was given a name for; in a jail, never through a link on the way there. */
export const makeNamedRunDir = async (dir: string): Promise<void> => {
    if (sandboxPathOf(dir) === undefined) {
        await mkdir(dir, { recursive: true, mode: 0o700 });
        return;
    }
    const opened = await openDirAsync(dirname(dir));
    try {
        await mkdir(below(opened.fd, basename(dir)), { mode: 0o700 });
    } finally {
        await opened.close();
    }
};

/** Writes several files in `dir` under one O_DIRECTORY|O_NOFOLLOW open, replacing what each held; never through a link. */
export const writeRunFiles = async (dir: string, files: readonly { readonly name: string; readonly content: string }[]): Promise<void> => {
    const opened = await openDirAsync(dir);
    try {
        for (const { name, content } of files) {
            const file = await open(below(opened.fd, name), FILE_FLAGS | constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC, 0o600);
            try {
                if (!(await file.stat()).isFile()) {
                    throw new Error("not a regular file");
                }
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

/** Takes `name` out of `dir`, a link there and never what it points at; one that is not there is what this wants. */
// allow(daemon-sync-io): one small file taken out of an open dir, as the rename above is
export const removeRunFile = (dir: string, name: string): void => withDir(dir, (at) => rmSync(at(name), { force: true }));

/** Part of a file, read from an offset, and how long the whole file was then. */
export interface FileRange {
    readonly data: Buffer;
    readonly size: number;
}

/** At most `bytes` of `name` in `dir` from byte `offset` on, with the file's whole size; never through a link. */
export const readRunFileAt = (dir: string, name: string, offset: number, bytes: number): FileRange =>
    withDir(dir, (at) => withFile(at(name), constants.O_RDONLY, (fd) => readFrom(fd, offset, bytes)));

/** Whether `dir` holds a regular file at `name`, answered without following a link: one standing there is no file. */
export const runFileThere = (dir: string, name: string): boolean => {
    try {
        // allow(daemon-sync-io): one name in an open dir, asked where the plain existence check it replaces was
        return withDir(dir, (at) => lstatSync(at(name)).isFile());
    } catch {
        // no such dir or no such file, or one reached only through a link, which holds nothing of the run's.
        return false;
    }
};

/** Whether a run's dir is still there, and reached through no link. */
export const runDirThere = (dir: string): boolean => {
    try {
        return withDir(dir, () => true);
    } catch {
        // gone, or something else standing in its place.
        return false;
    }
};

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
    withDir(dir, (at) =>
        withFile(at(name), constants.O_RDONLY, (fd) => {
            const { size, mtimeMs } = fstatSync(fd);
            const length = Math.min(size, bytes);
            const buffer = Buffer.alloc(length);
            const read = readSync(fd, buffer, 0, length, size - length);
            return { text: buffer.subarray(0, read).toString("utf8"), mtimeMs };
        }),
    );
