import { createHash } from "node:crypto";
import { cp, lstat, mkdir, readdir, readFile, readlink, rename, rm } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { errnoCode, undefinedIfMissing } from "@intentic/base/errors";

// A small folder that is one item or part of one (a skill, a role's own files, an extension written here): read as one
// digest, put in place of the one that is there, and put back.

export interface FolderReading {
    // Of every path and its content; absent when the folder is past what may be read while a list waits.
    readonly digest: string | undefined;
    readonly bytes: number;
    readonly changedAt: number;
}

// What a list reads at once. A skill or an extension past this carries a vendored tree, which is measured afterwards.
export const LISTED_AT_ONCE = { files: 400, bytes: 4 * 1024 * 1024 } as const;

interface FolderEntry {
    readonly path: string;
    readonly link: boolean;
    readonly executable: boolean;
    readonly bytes: number;
    readonly changedAt: number;
}

const entriesOf = async (dir: string, leave: (path: string) => boolean): Promise<FolderEntry[] | undefined> => {
    const found = await readdir(dir, { recursive: true, withFileTypes: true }).catch(undefinedIfMissing);
    if (found === undefined) {
        return undefined;
    }
    const files = found
        .filter((entry) => entry.isFile() || entry.isSymbolicLink())
        .map((entry) => relative(dir, join(entry.parentPath, entry.name)).split(sep).join("/"))
        .filter((path) => !leave(path));
    const read = files.map(async (path): Promise<FolderEntry> => {
        const stats = await lstat(join(dir, path));
        return {
            path,
            link: stats.isSymbolicLink(),
            executable: (stats.mode & 0o100) !== 0,
            bytes: stats.size,
            changedAt: Math.round(stats.mtimeMs),
        };
    });
    return (await Promise.all(read)).toSorted((left, right) => (left.path < right.path ? -1 : 1));
};

/** The folder as one digest, undefined when there is none. `leave` names what does not travel, relative to the folder. */
export const readFolder = async (
    dir: string,
    options: { readonly limit?: { readonly files: number; readonly bytes: number }; readonly leave?: (path: string) => boolean } = {},
): Promise<FolderReading | undefined> => {
    const entries = await entriesOf(dir, options.leave ?? (() => false));
    if (entries === undefined) {
        return undefined;
    }
    const bytes = entries.reduce((sum, entry) => sum + entry.bytes, 0);
    const changedAt = entries.reduce((latest, entry) => Math.max(latest, entry.changedAt), 0);
    if (options.limit !== undefined && (entries.length > options.limit.files || bytes > options.limit.bytes)) {
        return { digest: undefined, bytes, changedAt };
    }
    const digest = createHash("sha256");
    for (const { path, link, executable } of entries) {
        const content = link ? await readlink(join(dir, path)) : await readFile(join(dir, path));
        const kind = link ? "link" : executable ? "run" : "file";
        digest.update(JSON.stringify([path, kind, createHash("sha256").update(content).digest("hex")]));
    }
    return { digest: digest.digest("hex"), bytes, changedAt };
};

export const exists = async (path: string): Promise<boolean> => (await lstat(path).catch(undefinedIfMissing)) !== undefined;

// A rename, or a copy that appears whole and an erase where the two sit on different volumes.
const move = async (from: string, to: string): Promise<void> => {
    await mkdir(dirname(to), { recursive: true });
    try {
        await rename(from, to);
    } catch (failure) {
        if (errnoCode(failure) !== "EXDEV") {
            throw failure;
        }
        const partial = `${to}.partial`;
        await rm(partial, { recursive: true, force: true });
        await cp(from, partial, { recursive: true, preserveTimestamps: true, verbatimSymlinks: true });
        await rename(partial, to);
        await rm(from, { recursive: true, force: true });
    }
};

/**
 * Puts a staged folder at `to`, what stood there set aside at `aside`. Every step looks at what the last run left, so a
 * run after a crash goes on from there: what is aside is never written over, and a staged folder already moved is in place.
 */
export const putFolder = async (folder: {
    readonly staged: string | undefined;
    readonly to: string;
    readonly aside: string;
    readonly had: boolean;
}): Promise<void> => {
    const { staged, to, aside, had } = folder;
    if (had && !(await exists(aside)) && (await exists(to))) {
        await move(to, aside);
    }
    if (staged !== undefined && (await exists(staged))) {
        await rm(to, { recursive: true, force: true });
        await move(staged, to);
    }
};

/** Takes what `putFolder` placed out again and puts back what it set aside. */
export const putFolderBack = async ({ to, aside, had }: { readonly to: string; readonly aside: string; readonly had: boolean }): Promise<void> => {
    if (!had) {
        await rm(to, { recursive: true, force: true });
        return;
    }
    // Aside is empty once it was put back, by an undo that got this far before.
    if (await exists(aside)) {
        await rm(to, { recursive: true, force: true });
        await move(aside, to);
    }
};
