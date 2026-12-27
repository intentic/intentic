import type { Dirent } from "node:fs";
import { lstat, readdir, readlink } from "node:fs/promises";
import { join } from "node:path";
import { mapPool } from "@intentic/base/async";
import { errnoCode } from "@intentic/base/errors";
import type { AppStateRootSpec } from "./app-state-roots.js";
import { skippedAnywhere } from "./state-leavings.js";

// One file, folder or symlink under a root, as a snapshot records it and as a restore compares it.
export interface TreeEntry {
    readonly root: string;
    // Root-relative, forward slashes; never empty.
    readonly path: string;
    readonly kind: "file" | "dir" | "symlink";
    // Files only; 0 for the rest.
    readonly size: number;
    // Whole milliseconds: what utimes can set back exactly.
    readonly mtimeMs: number;
    // Permission bits.
    readonly mode: number;
    readonly uid: number;
    readonly gid: number;
    // Symlinks only.
    readonly target?: string;
}

export const entryKey = (entry: Pick<TreeEntry, "root" | "path">): string => `${entry.root}/${entry.path}`;

// Unchanged by the rule rsync uses: same kind, and for a file the same size and modification time. Mode and owner count
// too, since a restore sets them back.
export const sameEntry = (a: TreeEntry, b: TreeEntry): boolean =>
    a.kind === b.kind &&
    a.mode === b.mode &&
    a.uid === b.uid &&
    a.gid === b.gid &&
    (a.kind === "file" ? a.size === b.size && a.mtimeMs === b.mtimeMs : a.kind === "symlink" ? a.target === b.target : true);

const kindOf = (dirent: Dirent): TreeEntry["kind"] | undefined =>
    dirent.isDirectory() ? "dir" : dirent.isFile() ? "file" : dirent.isSymbolicLink() ? "symlink" : undefined;

const skipped = (spec: AppStateRootSpec, depth: number, name: string, isDir: boolean, path: string): boolean =>
    skippedAnywhere(name, isDir) ||
    spec.skip?.(path, isDir) === true ||
    (depth === 0 && spec.skipTop?.has(name) === true) ||
    (depth === 1 && isDir && spec.skipSecond?.has(name) === true) ||
    (depth === 0 && spec.onlyDirsHolding !== undefined && !isDir);

// Gone between being listed and being read: an app's temp file, a folder removed under the walk.
const vanished = (code: string | undefined): boolean => code === "ENOENT" || code === "ENOTDIR";

const present = (path: string): Promise<boolean> => lstat(path).then(
    () => true,
    () => false,
);

const listDir = async (dir: string): Promise<Dirent[]> => {
    try {
        return await readdir(dir, { withFileTypes: true });
    } catch (error) {
        if (vanished(errnoCode(error))) {
            return [];
        }
        throw error;
    }
};

// One entry as it stands now; undefined when it is gone.
export const readEntry = async (root: string, base: string, path: string): Promise<TreeEntry | undefined> => {
    const full = join(base, path);
    try {
        const stat = await lstat(full);
        const kind: TreeEntry["kind"] = stat.isDirectory() ? "dir" : stat.isSymbolicLink() ? "symlink" : "file";
        const entry: TreeEntry = {
            root,
            path,
            kind,
            size: kind === "file" ? stat.size : 0,
            mtimeMs: Math.round(stat.mtimeMs),
            mode: stat.mode & 0o7777,
            uid: stat.uid,
            gid: stat.gid,
        };
        return kind === "symlink" ? { ...entry, target: await readlink(full) } : entry;
    } catch (error) {
        if (vanished(errnoCode(error))) {
            return undefined;
        }
        throw error;
    }
};

// The entries directly in one folder that the root's rules keep.
const childrenOf = async (spec: AppStateRootSpec, base: string, rel: string, depth: number): Promise<TreeEntry[]> => {
    const dirents = (await listDir(rel === "" ? base : join(base, rel))).filter((dirent) => {
        const kind = kindOf(dirent);
        return kind !== undefined && !skipped(spec, depth, dirent.name, kind === "dir", rel === "" ? dirent.name : `${rel}/${dirent.name}`);
    });
    const entries = await Promise.all(
        dirents.map(async (dirent) => {
            const path = rel === "" ? dirent.name : `${rel}/${dirent.name}`;
            const holding = depth === 0 ? spec.onlyDirsHolding : undefined;
            if (holding !== undefined && !(await present(join(base, path, holding)))) {
                return undefined;
            }
            return readEntry(spec.id, base, path);
        }),
    );
    return entries.filter((entry): entry is TreeEntry => entry !== undefined);
};

// Folders read at once. One by one, a root of 750 folders took as many trips through the event loop, seconds of a busy
// daemon's, and every turn waits for the walk.
const FOLDERS_AT_ONCE = 32;

// Every entry under a root, parents before children (a level of folders at a time), without what the root's rules leave out. A root that is not there
// has no entries; an entry that vanishes while it is read is simply not taken. `base` reads the same tree from
// elsewhere (a snapshot's copy of the root).
export const walkRoot = async (spec: AppStateRootSpec, base: string = spec.path): Promise<TreeEntry[]> => {
    const out: TreeEntry[] = [];
    let folders = [""];
    for (let depth = 0; folders.length > 0; depth += 1) {
        const children = new Map<string, TreeEntry[]>();
        await mapPool(folders, FOLDERS_AT_ONCE, async (rel) => {
            children.set(rel, await childrenOf(spec, base, rel, depth));
        });
        const listed = folders.flatMap((rel) => children.get(rel) ?? []);
        out.push(...listed);
        folders = listed.filter((entry) => entry.kind === "dir").map((entry) => entry.path);
    }
    return out;
};
