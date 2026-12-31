import type { Dirent } from "node:fs";
import { realpathSync } from "node:fs";
import { readdir, readlink, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { mapPool } from "@intentic/base/async";
import { undefinedIfMissing } from "@intentic/base/errors";
import { held } from "@intentic/base/held";
import type { WorkspaceLink, WorkspaceTreeEntry } from "@intentic/sandbox-contract/schemas/workspace/workspace-tree";
import { compareListed } from "@intentic/sandbox-contract/schemas/workspace/name-order";
import { compileGitignore, type Matchers, walkMatchers } from "@intentic/workspace-ignore";
import { readRegularFile } from "../../store/plain-files/regular-file.js";
import { isUnder, realPathOf } from "./workspace-files-paths.js";

// What the workspace walks read of one directory, fresh or held between walks. The tree walk wants each entry followed
// (kind, size, link); the empty-folder scan wants only which entries are plain subdirectories. Both want the folder's
// own .gitignore, read only when the listing shows one.

// One directory entry with its symlink followed; isDir is the TARGET's kind, so a folder link expands like one.
// real is where the entry's bytes actually live; used for containment (link outside workspace) and the cycle guard.
// size and mtime are the file's, off one stat, which the listing carries; a directory has neither.
export interface Entry {
    readonly name: string;
    readonly isDir: boolean;
    readonly real: string;
    readonly size?: number;
    readonly mtime?: number;
    readonly link?: WorkspaceLink;
}

// A directory's size and .gitignore text (when it has one), and its entries followed on first ask, dirs before files
// then alphabetical: a walk that defers the folder for its size never pays a stat for it.
export interface DirListing {
    readonly size: number;
    readonly gitignore: string | undefined;
    readonly entries: () => Promise<readonly Entry[]>;
}

// A directory's plain subdirectories (a symlink is never one), how many entries are anything else, and its .gitignore.
export interface DirNames {
    readonly dirs: readonly string[];
    readonly others: number;
    readonly gitignore: string | undefined;
}

// undefined from either read means the directory could not be read, which is unknown, not empty. `matchers` compiles a
// folder's .gitignore for the walk's IgnoreScope, held exactly as long as the reads that carried its text.
export interface DirReads {
    readonly listing: (abs: string, real: string, realRoot: string) => Promise<DirListing | undefined>;
    readonly names: (abs: string) => Promise<DirNames | undefined>;
    readonly matchers: Matchers;
}

// Stats in flight at once while resolving one directory. Node's filesystem thread pool is four threads wide, so this is
// about queue depth, not parallelism: a folder of ten thousand files used to enqueue ten thousand stats in one go and
// every other read on the daemon — the file being opened, the diff being drawn — waited behind all of them.
const STAT_POOL = 64;

// Directory reads in flight at once for the empty-folder scan, whose recursion otherwise opens every branch together.
const NAMES_POOL = 16;

// Resolves one directory entry; a plain directory costs no syscall (dirent alone), a plain file one stat for its size
// and when it last changed.
// A symlink costs stat (kind and size; failure marks it dangling, still listed), readlink (display text), realpath
// (cycle guard).
const followEntry = async (dirent: Dirent, dirAbs: string, realDir: string, realRoot: string): Promise<Entry> => {
    const name = dirent.name;
    const abs = join(dirAbs, name);
    if (!dirent.isSymbolicLink()) {
        if (dirent.isDirectory()) {
            return { name, isDir: true, real: join(realDir, name) };
        }
        const stats = await stat(abs).catch(() => undefined);
        return {
            name,
            isDir: false,
            real: join(realDir, name),
            ...(stats === undefined ? {} : { size: stats.size, mtime: Math.round(stats.mtimeMs) }),
        };
    }
    const [target, to, real] = await Promise.all([stat(abs).catch(() => undefined), readlink(abs).catch(() => abs), realPathOf(abs)]);
    if (target === undefined) {
        return { name, isDir: false, real, link: { to, state: "broken" } };
    }
    const inside = isUnder(realRoot, real) !== undefined;
    return {
        name,
        isDir: target.isDirectory(),
        real,
        ...(target.isDirectory() ? {} : { size: target.size, mtime: Math.round(target.mtimeMs) }),
        link: inside ? { to } : { to, state: "outside" },
    };
};

// One entry as the /workspace/tree wire shape draws it, built mutably so a walk can fill `children` in once it lists them.
export type TreeDraft = Pick<WorkspaceTreeEntry, "name" | "path" | "type"> & {
    size?: number;
    mtime?: number;
    ignored?: boolean;
    link?: WorkspaceLink;
    children?: TreeDraft[];
};

// One place for it, so every listing of the tree (the walk, the lazy one, the resident model) says the same of an entry.
export const treeDraft = (entry: Omit<Entry, "real">, path: string, ignored: boolean): TreeDraft => {
    const draft: TreeDraft = { name: entry.name, path, type: entry.isDir ? "dir" : "file" };
    if (entry.size !== undefined) {
        draft.size = entry.size;
    }
    if (entry.mtime !== undefined) {
        draft.mtime = entry.mtime;
    }
    if (ignored) {
        draft.ignored = true;
    }
    if (entry.link !== undefined) {
        draft.link = entry.link;
    }
    return draft;
};

// Dirs before files, then natural name order (name-order.ts), on the followed kind.
export const byKind = (a: Pick<Entry, "name" | "isDir">, b: Pick<Entry, "name" | "isDir">): number => compareListed({ name: a.name, dir: a.isDir }, { name: b.name, dir: b.isDir });

// The size comes back with the entry rather than being stat'd again one at a time by the callers: on a workspace of a
// few thousand files that is the difference between a listing the browser waits a second for and one it waits a moment
// for. Pooled, and written back by index, then sorted by kind.
export const followEntries = async (dirAbs: string, realDir: string, realRoot: string, dirents: readonly Dirent[]): Promise<Entry[]> => {
    const out: Entry[] = Array.from({ length: dirents.length });
    await mapPool(
        dirents.map((dirent, index) => ({ dirent, index })),
        STAT_POOL,
        async ({ dirent, index }) => {
            out[index] = await followEntry(dirent, dirAbs, realDir, realRoot);
        },
    );
    return out.sort(byKind);
};

// A directory's entries and its .gitignore's text; undefined when either cannot be read. A .gitignore that is there but
// unreadable leaves the folder's rules unknown, so the whole read is unknown: listed without them, what it ignores would
// show as tracked and be offered for deletion. A named pipe at that name holds no rules, and is not waited on.
export const readDirents = async (abs: string): Promise<{ readonly dirents: readonly Dirent[]; readonly gitignore: string | undefined } | undefined> => {
    try {
        const dirents = await readdir(abs, { withFileTypes: true });
        const ruled = dirents.some((dirent) => dirent.name === ".gitignore" && !dirent.isDirectory());
        const rules = ruled ? await readRegularFile(join(abs, ".gitignore"), {}).catch(undefinedIfMissing) : undefined;
        return { dirents, gitignore: rules?.bytes.toString("utf8") };
    } catch {
        return undefined;
    }
};

const readListing = async (abs: string, real: string, realRoot: string): Promise<DirListing | undefined> => {
    const read = await readDirents(abs);
    if (read === undefined) {
        return undefined;
    }
    const { dirents, gitignore } = read;
    let followed: Promise<Entry[]> | undefined;
    return {
        size: dirents.length,
        gitignore,
        entries: () => {
            followed ??= followEntries(abs, real, realRoot, dirents);
            return followed;
        },
    };
};

const readNames = async (abs: string): Promise<DirNames | undefined> => {
    const read = await readDirents(abs);
    if (read === undefined) {
        return undefined;
    }
    const { dirents, gitignore } = read;
    const dirs = dirents.filter((dirent) => dirent.isDirectory()).map((dirent) => dirent.name);
    return { dirs, others: dirents.length - dirs.length, gitignore };
};

// Runs at most `size` tasks at once, the rest queued in arrival order; a finishing task hands its slot to the next.
export const pool = (size: number): (<T>(task: () => Promise<T>) => Promise<T>) => {
    let running = 0;
    const waiting: (() => void)[] = [];
    return async (task) => {
        if (running >= size) {
            await new Promise<void>((admit) => waiting.push(admit));
        } else {
            running += 1;
        }
        try {
            return await task();
        } finally {
            const next = waiting.shift();
            if (next === undefined) {
                running -= 1;
            } else {
                next();
            }
        }
    };
};

// Every read straight from disk: for a root no watcher reports on, where nothing held could be known to be current.
export const freshDirReads = (): DirReads => {
    const limit = pool(NAMES_POOL);
    return { listing: readListing, names: (abs) => limit(() => readNames(abs)), matchers: walkMatchers() };
};

// Milliseconds a held read stands with no watcher event about it: a folder made under a name the watcher ignores
// (node_modules, dist) sends none, so this is how late such a folder may show.
const HELD_MS = 10_000;

export interface HeldDirReads extends DirReads {
    // Root-relative paths the watcher saw change; empty means an unnamed change, which drops everything held.
    readonly changed: (relPaths: readonly string[]) => void;
}

// Reads held between walks of one watched root; a changed path drops the folder holding it and its own listing. Each is
// held until the watcher names it or HELD_MS passes (@intentic/base/held), and so are the compiled .gitignore matchers,
// which remember every path they answered: they go when nothing held could still carry their text.
export const heldDirReads = (root: string, now: () => number = Date.now): HeldDirReads => {
    const base = resolve(root);
    let realBase = base;
    try {
        // allow(daemon-sync-io): once per watched root, as the daemon is composed and before it serves
        realBase = realpathSync(base);
    } catch {
        // An unresolvable root still walks by its own name; the watcher's paths then land on that name too.
    }
    const bound = { maxAgeMs: HELD_MS, now };
    const listings = held<string, Promise<DirListing | undefined>>(bound);
    const names = held<string, Promise<DirNames | undefined>>(bound);
    const matchers = held<string, ReturnType<Matchers>>(bound);
    const limit = pool(NAMES_POOL);
    const drop = (abs: string): void => {
        for (const reads of [listings, names]) {
            reads.drop(abs);
            reads.drop(dirname(abs));
        }
    };
    return {
        listing: (abs, real, realRoot) => listings.get(real, () => readListing(abs, real, realRoot)),
        names: (abs) => names.get(abs, () => limit(() => readNames(abs))),
        matchers: (gitignore) => matchers.get(gitignore, () => compileGitignore(gitignore)),
        changed: (relPaths) => {
            if (relPaths.length === 0) {
                listings.clear();
                names.clear();
                matchers.clear();
                return;
            }
            for (const rel of relPaths) {
                drop(join(base, rel));
                drop(join(realBase, rel));
            }
        },
    };
};
