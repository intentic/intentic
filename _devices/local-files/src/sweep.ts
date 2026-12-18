import type { Dirent } from "node:fs";
import { readdir, realpath, stat } from "node:fs/promises";
import { join } from "node:path";
import { isLockedWorkspacePath } from "@intentic/sandbox-contract/state/workspace-state";
import type { IgnoreScope } from "@intentic/workspace-ignore";
import { hides, hidesReal, type Reach, within } from "./paths.js";
import type { Cut } from "./search-hits.js";
import { scopeAt } from "./walk.js";

// The files a search or a lookup reads, found the way the explorer finds them (walk.ts): breadth first, a folder's
// .gitignore and the ignored folders (node_modules, build output) skipped unless asked for, a version history never
// entered. A link is read only as a file that stays inside the folder; a linked folder is not entered, so no walk goes
// round in a loop or out of the folder. A document's own window reads nothing hidden from it (paths.ts, Reach): no
// dotfile, no folder of them, and no link to one. Bounded by a count and a clock, since a folder on the user's disk can
// be their whole home directory.

export interface SweptFile {
    // Root-relative, forward slashes: the path every answer speaks in.
    readonly path: string;
    // Where its bytes are, with no link left in the way.
    readonly abs: string;
}

export interface SweepBounds {
    // The subtree to look in, as segments below the root; empty for the whole folder.
    readonly dir: readonly string[];
    readonly includeIgnored: boolean;
    readonly maxFiles: number;
    // Whether the time for the walk is up.
    readonly over: () => boolean;
    // Whether a found file is one the caller wants: an `include` pattern, a name.
    readonly wanted: (path: string) => boolean;
}

export interface Swept {
    readonly files: readonly SweptFile[];
    // The bound that stopped the walk before the folder was all looked at, if one did.
    readonly cut?: Cut | undefined;
}

interface Folder {
    readonly abs: string;
    readonly rel: string;
    readonly scope: IgnoreScope;
}

// A version history is never searched, even with the ignored folders let in; Intentic's own records only where the
// file API refuses them; and nothing hidden from a document's own window.
const closed = (reach: Reach, name: string, path: string): boolean => name === `.git` || isLockedWorkspacePath(path) || hides(reach, path);

// allow(silent-catch): each of these failing is a fact about the entry (gone, unreadable, dangling): nothing to read.
const quietly = <T>(read: Promise<T>): Promise<T | undefined> => read.catch(() => undefined);

// A linked entry as a file to read: its real path when it is a file inside the root the window may read.
const linkedFile = async (reach: Reach, abs: string): Promise<string | undefined> => {
    const real = await quietly(realpath(abs));
    const found = real === undefined || !within(reach.root, real) || hidesReal(reach, real) ? undefined : await quietly(stat(real));
    return found?.isFile() === true ? real : undefined;
};

// One folder's entries in name order: its files, and its folders to look in next.
const listed = async (reach: Reach, folder: Folder, bounds: SweepBounds): Promise<{ files: SweptFile[]; folders: Folder[] }> => {
    const scope = await quietly(folder.scope.descend(folder.abs, folder.rel));
    const dirents: Dirent[] = scope === undefined ? [] : ((await quietly(readdir(folder.abs, { withFileTypes: true }))) ?? []);
    const files: SweptFile[] = [];
    const folders: Folder[] = [];
    for (const dirent of dirents.toSorted((a, b) => (a.name < b.name ? -1 : 1))) {
        const path = folder.rel === `` ? dirent.name : `${folder.rel}/${dirent.name}`;
        const abs = join(folder.abs, dirent.name);
        if (
            scope === undefined ||
            closed(reach, dirent.name, path) ||
            (!bounds.includeIgnored && scope.isIgnored(dirent.name, path, dirent.isDirectory()))
        ) {
            continue;
        }
        if (dirent.isDirectory()) {
            folders.push({ abs, rel: path, scope });
        } else if (dirent.isFile() && bounds.wanted(path)) {
            files.push({ path, abs });
        } else if (dirent.isSymbolicLink() && bounds.wanted(path)) {
            // links are few, and each is resolved before the next is listed
            const real = await linkedFile(reach, abs);
            if (real !== undefined) {
                files.push({ path, abs: real });
            }
        }
    }
    return { files, folders };
};

// Every file under `bounds.dir` the caller wants, shallowest first, until a bound stops the walk.
export const sweep = async (reach: Reach, bounds: SweepBounds): Promise<Swept> => {
    const root = reach.root;
    const start = await scopeAt(root, bounds.dir);
    const startAbs = await quietly(realpath(join(root, ...bounds.dir)));
    const unread = startAbs === undefined || !within(root, startAbs) || hides(reach, bounds.dir.join(`/`)) || hidesReal(reach, startAbs);
    if (start === undefined || unread || (start.ignored && !bounds.includeIgnored)) {
        return { files: [] };
    }
    const files: SweptFile[] = [];
    let level: Folder[] = [{ abs: startAbs, rel: bounds.dir.join(`/`), scope: start.scope }];
    while (level.length > 0) {
        const next: Folder[] = [];
        for (const folder of level) {
            if (files.length >= bounds.maxFiles || bounds.over()) {
                return { files: files.slice(0, bounds.maxFiles), cut: files.length >= bounds.maxFiles ? `files` : `time` };
            }
            // breadth first by design: a level lists before the next, under one bound
            const found = await listed(reach, folder, bounds);
            files.push(...found.files);
            next.push(...found.folders);
        }
        level = next;
    }
    return { files: files.slice(0, bounds.maxFiles), cut: files.length > bounds.maxFiles ? `files` : undefined };
};
