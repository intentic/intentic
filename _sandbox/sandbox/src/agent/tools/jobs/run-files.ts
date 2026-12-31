import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from "node:fs";
import { type FileHandle, lstat, mkdir, mkdtemp, open, rename, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { queueOnFile } from "@intentic/base/fs";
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

// The directory as opened: a link standing in for it is refused, and once open, renaming or replacing it changes nothing
// for the paths below, which walk the open descriptor rather than the name.
const openDir = async (dir: string): Promise<FileHandle> => {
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

// One regular file as opened: a pipe, a device or a directory at its name is refused like a link.
const withFile = async <T>(path: string, flags: number, use: (file: FileHandle) => Promise<T>): Promise<T> => {
    const file = await open(path, FILE_FLAGS | flags, 0o600);
    try {
        if (!(await file.stat()).isFile()) {
            throw new Error("not a regular file");
        }
        return await use(file);
    } finally {
        await file.close();
    }
};

/** Part of a file, read from an offset, and how long the whole file was then. */
export interface FileRange {
    readonly data: Buffer;
    readonly size: number;
}

const readFrom = async (file: FileHandle, offset: number, bytes: number): Promise<FileRange> => {
    const { size } = await file.stat();
    const start = Math.min(Math.max(0, offset), size);
    const buffer = Buffer.alloc(Math.max(0, Math.min(size - start, bytes)));
    const { bytesRead } = await file.read(buffer, 0, buffer.length, start);
    return { data: buffer.subarray(0, bytesRead), size };
};

/** A run's dir while it is open: its files, each reached by the open descriptor and never through a link. */
export interface OpenRunDir {
    // Replaces what the file held.
    readonly write: (name: string, content: string) => Promise<void>;
    // Creates the file where there is none.
    readonly append: (name: string, content: string) => Promise<void>;
    // Written beside it and renamed over it, so whoever looks finds a whole file or none; a link at the name is replaced.
    readonly replace: (name: string, content: string, staged?: string) => Promise<void>;
    // Whether a regular file stands there: a link is no file.
    readonly there: (name: string) => Promise<boolean>;
}

const runDirAt = (dir: FileHandle): OpenRunDir => {
    const put = (name: string, content: string, flags: number): Promise<void> =>
        withFile(below(dir.fd, name), constants.O_WRONLY | constants.O_CREAT | flags, (file) => file.writeFile(content));
    return {
        write: (name, content) => put(name, content, constants.O_TRUNC),
        append: (name, content) => put(name, content, constants.O_APPEND),
        replace: async (name, content, staged = `${name}.part`) => {
            await put(staged, content, constants.O_TRUNC);
            await rename(below(dir.fd, staged), below(dir.fd, name));
        },
        there: async (name) =>
            lstat(below(dir.fd, name)).then(
                (stats) => stats.isFile(),
                // not there, which is the answer.
                () => false,
            ),
    };
};

// One dir's reads and writes take turns, in the order they were asked: an end is written once whoever writes it, a line
// said after another lands after it, and a read finds what was written before it.
const withDir = <T>(dir: string, use: (opened: FileHandle) => Promise<T>): Promise<T> =>
    queueOnFile(dir, async () => {
        const opened = await openDir(dir);
        try {
            return await use(opened);
        } finally {
            await opened.close();
        }
    });

/** Runs `use` on `dir` as opened, with nothing else of the daemon's written there meanwhile; it may ask nothing else of this module. */
export const inRunDir = <T>(dir: string, use: (run: OpenRunDir) => Promise<T>): Promise<T> => withDir(dir, (opened) => use(runDirAt(opened)));

/** Resolves once everything asked of `dir` so far is done. */
export const runDirSettled = (dir: string): Promise<void> => queueOnFile(dir, async () => undefined);

/** Writes `name` in `dir`, replacing what it held; never through a link. */
export const writeRunFile = (dir: string, name: string, content: string): Promise<void> => inRunDir(dir, (run) => run.write(name, content));

/* A COMMAND'S FILES ARE MADE OFF THE EVENT LOOP. Every shell command an agent runs makes a directory and four to six files
   here, and a new file waits for the disk's journal: while a build kept the disk full, the daemon's one thread sat in
   that `mkdir` for up to 1.4 s at a time, over half of all it spent blocked in ten minutes of 2026-12-25, with every
   other agent's stream and every open window waiting behind it. */

/** A fresh private dir for one run under `root`. */
export const makeRunDir = async (root: string): Promise<string> => {
    if (sandboxPathOf(root) === undefined) {
        return mkdtemp(join(root, "intentic-run-"));
    }
    const opened = await openDir(root);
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
    const opened = await openDir(dirname(dir));
    try {
        await mkdir(below(opened.fd, basename(dir)), { mode: 0o700 });
    } finally {
        await opened.close();
    }
};

/** Writes several files in `dir` under one O_DIRECTORY|O_NOFOLLOW open, replacing what each held; never through a link. */
export const writeRunFiles = async (dir: string, files: readonly { readonly name: string; readonly content: string }[]): Promise<void> => {
    await inRunDir(dir, async (run) => {
        for (const { name, content } of files) {
            await run.write(name, content);
        }
    });
};

/** Appends to `name` in `dir`, creating it; never through a link. */
export const appendRunFile = (dir: string, name: string, content: string): Promise<void> => inRunDir(dir, (run) => run.append(name, content));

/** Writes `name` in `dir` whole, by a rename: it replaces a link there rather than following it. */
export const replaceRunFile = (dir: string, name: string, content: string, staged?: string): Promise<void> => inRunDir(dir, (run) => run.replace(name, content, staged));

/** Takes `name` out of `dir`, a link there and never what it points at; one that is not there is what this wants. */
export const removeRunFile = (dir: string, name: string): Promise<void> => withDir(dir, (opened) => rm(below(opened.fd, name), { force: true }));

/** At most `bytes` of `name` in `dir` from byte `offset` on, with the file's whole size; never through a link. */
export const readRunFileAt = (dir: string, name: string, offset: number, bytes: number): Promise<FileRange> =>
    withDir(dir, (opened) => withFile(below(opened.fd, name), constants.O_RDONLY, (file) => readFrom(file, offset, bytes)));

/** Whether `dir` holds a regular file at `name`, answered without following a link: one standing there is no file. */
export const runFileThere = (dir: string, name: string): Promise<boolean> =>
    inRunDir(dir, (run) => run.there(name)).catch(
        // no such dir, or one reached only through a link, which holds nothing of the run's.
        () => false,
    );

/** Whether a run's dir is still there, and reached through no link. */
export const runDirThere = (dir: string): Promise<boolean> =>
    withDir(dir, async () => true).catch(
        // gone, or something else standing in its place.
        () => false,
    );

/** The same read of a file the job's processes write to outside its dir (job-redirects.ts), which is theirs, not planted. */
export const readFileAt = async (path: string, offset: number, bytes: number): Promise<FileRange> => {
    const file = await open(path, constants.O_RDONLY);
    try {
        return await readFrom(file, offset, bytes);
    } finally {
        await file.close();
    }
};

/** A file's text and when it last changed. */
export interface RunFileText {
    readonly text: string;
    readonly mtimeMs: number;
}

/** `name` in `dir` and when it last changed, or its last `bytes` only; never through a link. */
export const readRunFile = (dir: string, name: string, bytes = Number.POSITIVE_INFINITY): Promise<RunFileText> =>
    withDir(dir, (opened) =>
        withFile(below(opened.fd, name), constants.O_RDONLY, async (file) => {
            const { size, mtimeMs } = await file.stat();
            const length = Math.min(size, bytes);
            const buffer = Buffer.alloc(length);
            const { bytesRead } = await file.read(buffer, 0, length, size - length);
            return { text: buffer.subarray(0, bytesRead).toString("utf8"), mtimeMs };
        }),
    );

/* THE READS THAT CANNOT LET GO OF THE LOOP. Whether a job has ended is asked in the same step as what follows from it
   (background-jobs.ts): its turn's settle forgets it or hands it to a watch, a stop, a keep and a hand-over each take it,
   the sweep writes its end down. An await between the look and the change would let two of them act on one answer: a job
   that ended handed to a watch as running, or its end said twice. Each is one name looked at, or one exit code read,
   through the same open dir as every read above, and writes nothing. */

const withDirNow = <T>(dir: string, use: (at: (name: string) => string) => T): T => {
    const jailed = sandboxPathOf(dir);
    const opened: number[] = [];
    const enter = (path: string): number => {
        // allow(daemon-sync-io): a job's state is read and changed in one step (the note above says which race an await opens)
        const fd = openSync(path, DIR_FLAGS);
        opened.push(fd);
        return fd;
    };
    try {
        let fd = enter(jailed?.sandbox ?? dir);
        for (const name of jailed?.below ?? []) {
            fd = enter(below(fd, name));
        }
        return use((name) => below(fd, name));
    } finally {
        for (const fd of opened) {
            // allow(daemon-sync-io): lets go of a descriptor that was only read
            closeSync(fd);
        }
    }
};

/** runDirThere, answered in this step. */
export const runDirThereNow = (dir: string): boolean => {
    try {
        return withDirNow(dir, () => true);
    } catch {
        // gone, or something else standing in its place.
        return false;
    }
};

/** runFileThere, answered in this step. */
export const runFileThereNow = (dir: string, name: string): boolean => {
    try {
        // allow(daemon-sync-io): a job's state is read and changed in one step (the note above says which race an await opens)
        return withDirNow(dir, (at) => lstatSync(at(name)).isFile());
    } catch {
        // no such dir or no such file, or one reached only through a link, which holds nothing of the run's.
        return false;
    }
};

/** readRunFile's last `bytes` of a small file, answered in this step. */
export const readRunFileNow = (dir: string, name: string, bytes: number): RunFileText =>
    withDirNow(dir, (at) => {
        // allow(daemon-sync-io): a job's state is read and changed in one step (the note above says which race an await opens)
        const fd = openSync(at(name), FILE_FLAGS | constants.O_RDONLY);
        try {
            // allow(daemon-sync-io): of a descriptor already open, which is answered from memory
            const stats = fstatSync(fd);
            if (!stats.isFile()) {
                throw new Error("not a regular file");
            }
            const length = Math.min(stats.size, bytes);
            const buffer = Buffer.alloc(length);
            // allow(daemon-sync-io): an exit code, read in the step that writes the job's end down
            const read = readSync(fd, buffer, 0, length, stats.size - length);
            return { text: buffer.subarray(0, read).toString("utf8"), mtimeMs: stats.mtimeMs };
        } finally {
            // allow(daemon-sync-io): lets go of a descriptor that was only read
            closeSync(fd);
        }
    });
