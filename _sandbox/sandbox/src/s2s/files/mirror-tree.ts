import type { Stats } from "node:fs";
import { lstat, mkdir, readdir, rmdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import { undefinedIfMissing } from "@intentic/base/errors";
import { foldPath } from "@intentic/sandbox-contract/policy/fence-paths";
import type { WrittenFile } from "./mirror-store.js";

/* A MIRROR ON DISK (2026-12-14), the mirroring side: `refs/mirrors/<dir>/`, one folder per contact, holding each file at
 * the path the sharing sandbox lists it under. Everything here is lstat-based and follows no link: a link, or anything
 * that is not a plain file or folder, is something a mirror never holds. The sharing sandbox's paths are not trusted
 * either: one is written only when it is already in canonical form (mirroredPath), so it can never climb out. */

// Where every mirror lives, workspace-relative: on the reference shelf, which no repository tracks and every turn sees.
export const MIRRORS_DIR = "refs/mirrors";
// Where a large file is put together before it moves into its mirror: on the same disk, and inside no mirror. A contact's
// folder name never starts with a dot (contactServerName), so it is never this one.
export const STAGING_DIR = `${MIRRORS_DIR}/.staging`;

// How many entries a mirror's walk reads at most: past it, the folder holds far more than any listing named.
const WALK_MAX = 100_000;

/** Whether a path the sharing sandbox listed is one a mirror holds as is: relative, canonical, never inside a `.git`. */
export const mirroredPath = (path: string): boolean => foldPath(path) === path && path !== "" && !path.split("/").includes(".git");

/** Whether a listing names a file under another file it names (`a` and `a/b`), which no folder can hold. */
export const nestedPath = (paths: ReadonlySet<string>): string | undefined => {
    for (const path of paths) {
        const segments = path.split("/");
        for (let end = 1; end < segments.length; end += 1) {
            if (paths.has(segments.slice(0, end).join("/"))) {
                return path;
            }
        }
    }
    return undefined;
};

/** The stat a written file is remembered by: unchanged, its bytes are still the ones hashed. */
export const writtenOf = (sha256: string, stats: Stats): WrittenFile => ({ sha256, size: stats.size, ino: stats.ino, mtimeMs: stats.mtimeMs });

export const sameAsWritten = (written: WrittenFile | undefined, stats: Stats): written is WrittenFile =>
    written !== undefined && written.size === stats.size && written.ino === stats.ino && written.mtimeMs === stats.mtimeMs;

// What a walk found: plain files by path, what is neither file nor folder (a link, a socket), and the folders, deepest last.
export interface LocalTree {
    readonly files: Map<string, Stats>;
    readonly odd: string[];
    readonly dirs: string[];
}

/** Every entry under a mirror's folder, without following a link; a folder holding too much throws. */
export const walkMirror = async (abs: string): Promise<LocalTree> => {
    const tree: LocalTree = { files: new Map(), odd: [], dirs: [] };
    // The mirror's own folder first: a link there is never followed, only named ("") to be moved aside.
    const root = await lstat(abs).catch(undefinedIfMissing);
    if (root === undefined || !root.isDirectory()) {
        return root === undefined ? tree : { ...tree, odd: [""] };
    }
    let seen = 0;
    const visit = async (rel: string): Promise<void> => {
        for (const name of (await readdir(join(abs, rel)).catch(undefinedIfMissing)) ?? []) {
            seen += 1;
            if (seen > WALK_MAX) {
                throw new Error(`the mirror's folder holds more than ${WALK_MAX} entries`);
            }
            const path = rel === "" ? name : `${rel}/${name}`;
            const stats = await lstat(join(abs, path)).catch(undefinedIfMissing);
            if (stats?.isDirectory() === true) {
                tree.dirs.push(path);
                await visit(path);
            } else if (stats?.isFile() === true) {
                tree.files.set(path, stats);
            } else if (stats !== undefined) {
                tree.odd.push(path);
            }
        }
    };
    await visit("");
    return tree;
};

/**
 * Makes `rel` (inside `base`) a real folder, segment by segment: one missing is made; one that is a file or a link is
 * handed to `blocked` first (which moves it away), so nothing is ever written through a link.
 */
export const realFolder = async (base: string, rel: string, blocked: (path: string) => Promise<void>): Promise<void> => {
    const segments = rel === "" ? [] : rel.split("/");
    for (let end = 1; end <= segments.length; end += 1) {
        const path = segments.slice(0, end).join("/");
        const stats = await lstat(join(base, path)).catch(undefinedIfMissing);
        if (stats?.isDirectory() === true) {
            continue;
        }
        if (stats !== undefined) {
            await blocked(path);
        }
        await mkdir(join(base, path));
    }
};

/** The workspace's `refs/mirrors` as real folders: one that is a link or a file is left alone, and nothing is mirrored. */
export const mirrorsHome = async (root: string): Promise<void> =>
    realFolder(root, MIRRORS_DIR, async (path) => {
        throw new Error(`${path} is not a folder here, so no mirror is kept`);
    });

/** Whether `refs/mirrors` is real folders all the way, or absent: never a link a walk would follow out of the workspace. */
export const mirrorsHomeIsReal = async (root: string): Promise<boolean> => {
    const segments = MIRRORS_DIR.split("/");
    for (let end = 1; end <= segments.length; end += 1) {
        const stats = await lstat(join(root, ...segments.slice(0, end))).catch(undefinedIfMissing);
        if (stats === undefined) {
            return true;
        }
        if (!stats.isDirectory()) {
            return false;
        }
    }
    return true;
};

/** Removes every folder under a mirror left empty, deepest first; one still holding something stays. */
export const pruneFolders = async (abs: string, dirs: readonly string[]): Promise<void> => {
    for (const dir of dirs.toSorted((left, right) => right.split("/").length - left.split("/").length)) {
        // allow(silent-catch): a folder still holding something (ENOTEMPTY) stays, which is the point of trying
        await rmdir(join(abs, dir)).catch(() => undefined);
    }
};

/** A file this side wrote and the sharing side no longer lists: removed outright, as the sharing side removed it. */
export const dropFile = async (abs: string): Promise<void> => unlink(abs).catch(undefinedIfMissing);
