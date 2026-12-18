import type { Stats } from "node:fs";
import { lstat, realpath, stat } from "node:fs/promises";
import hostPath, { basename, dirname, join, type PlatformPath, relative, sep } from "node:path";
import { isInside, windowsHolds } from "@intentic/base/contained";
import { undefinedIfMissing } from "@intentic/base/errors";

// Every path a window names is root-relative with forward slashes, as the contract carries it, and is only ever
// resolved here: lexically first (no `..`, no drive, no NUL), then on disk, where the real path of whatever exists must
// still be inside the root. The second check is the one that matters on a user's own disk, where a link inside a folder
// can point anywhere on it.

// Why a path resolved to nothing: not a path this side accepts, or nothing at it.
export type Unresolved = { readonly kind: "refused"; readonly why: string } | { readonly kind: "missing" };
export type Resolved = { readonly kind: "found"; readonly abs: string } | Unresolved;

// Whether `abs` is `root` itself or somewhere under it; both real paths. `..name` is a legal file name, so only a
// whole `..` segment counts as leaving. Read by this platform's path rules unless others are named: Windows compares
// without case.
export const within = (root: string, abs: string, rules: PlatformPath = hostPath): boolean =>
    // Only which path rules apply matters to isInside, so any POSIX platform stands for the rest.
    isInside(root, abs, { platform: rules === hostPath.win32 ? `win32` : `linux` });

// The path's segments once it is known not to leave the root by spelling alone; undefined when it tries to. A
// backslash is refused rather than read: it is a separator on Windows and a name character elsewhere, and a path that
// means two things is not one to guess at. On Windows, so is a name Windows cannot hold: (2026-10-06) base's
// `windowsHolds` keeps the rule and what NTFS was measured doing with such names.
export const segmentsOf = (path: string, platform: NodeJS.Platform = process.platform): readonly string[] | undefined => {
    if (path.includes(`\0`) || path.includes(`\\`)) {
        return undefined;
    }
    const segments = path.split(`/`).filter((segment) => segment !== `` && segment !== `.`);
    if (segments.includes(`..`) || /^[A-Za-z]:$/.test(segments[0] ?? ``)) {
        return undefined;
    }
    return platform === `win32` && !segments.every(windowsHolds) ? undefined : segments;
};

// The root-relative spelling of a path, `""` for the root: the key every grant and event speaks in.
export const cleanRelPath = (path: string): string | undefined => segmentsOf(path)?.join(`/`);

// Why a path is refused whose real path leaves the folder, however it was spelled.
export const OUTSIDE = `outside this folder`;

// What a window reads: its folder, and for a document opened on its own (a file grant, grants.ts) that document, by its
// path in the folder. A Grant is one. A document's window reads the folder for the pictures and links beside the
// document, but nothing hidden in it, so a note opened from a home folder never reaches `.ssh`, `.aws` or `.config`:
// no path with a name in it that starts with a dot, whether it is spelled that way or a link leads there, except the
// document itself (a `.bashrc` opened on its own). Every read of a path (resolveExisting), listing (walk.ts) and search
// (search.ts) asks `hides`; a folder's window has no document, and reads all of it.
export interface Reach {
    readonly root: string;
    readonly file?: string | undefined;
}

// Why a document's own window is refused a hidden path beside it.
export const HIDDEN = `A document opened on its own can't read hidden files beside it.`;

// Whether `reach` keeps `path` (root-relative, forward slashes, as segmentsOf leaves it) from its window.
export const hides = (reach: Reach, path: string): boolean =>
    reach.file !== undefined && path !== reach.file && path.split(`/`).some((name) => name.startsWith(`.`));

// The same, of where something really is: a real path below the root, however it was reached. One outside the root is
// not hidden but outside, which every caller refuses on its own.
export const hidesReal = (reach: Reach, abs: string): boolean =>
    reach.file !== undefined && within(reach.root, abs) && hides(reach, relative(reach.root, abs).split(sep).join(`/`));

const realOf = (abs: string): Promise<string | undefined> =>
    // allow(silent-catch): a path that does not resolve is the undefined its callers read as "nothing there".
    realpath(abs).catch(() => undefined);

// An existing file or folder `reach` may read, as its real path: inside the root, and nothing hidden from a document's
// window by its spelling or by where it leads.
export const resolveExisting = async (reach: Reach, path: string): Promise<Resolved> => {
    const segments = segmentsOf(path);
    if (segments === undefined) {
        return { kind: `refused`, why: `invalid path` };
    }
    if (hides(reach, segments.join(`/`))) {
        return { kind: `refused`, why: HIDDEN };
    }
    const real = await realOf(join(reach.root, ...segments));
    if (real === undefined) {
        return { kind: `missing` };
    }
    if (!within(reach.root, real)) {
        return { kind: `refused`, why: OUTSIDE };
    }
    return hidesReal(reach, real) ? { kind: `refused`, why: HIDDEN } : { kind: `found`, abs: real };
};

// Why a write is refused at a link that resolves to nothing (dangling, or a loop): where it would land is unknowable
// until the write creates it, and a link can name any place on the disk.
export const brokenLink = (name: string): string => `“${name}” is a link to something that isn't there.`;

export const entryOf = (abs: string): Promise<Stats | undefined> =>
    // Nothing at the path at all, not even a link, is the undefined its caller walks past.
    lstat(abs).catch(undefinedIfMissing);

// Where a link at `abs` leads when a write names it: the real path it resolves to inside the root, never past it, and
// never a place that is not there yet.
const throughLink = async (root: string, abs: string): Promise<Resolved> => {
    const real = await realOf(abs);
    if (real === undefined) {
        return { kind: `refused`, why: brokenLink(basename(abs)) };
    }
    return within(root, real) ? { kind: `found`, abs: real } : { kind: `refused`, why: OUTSIDE };
};

// Where a write to `path` lands, as a path with no link anywhere in it: the real path of the file when it exists, else
// the real path of its nearest existing ancestor with the missing names below it, which the write creates fresh. The
// name itself is looked at by lstat first, so a link there is followed only to a real place inside the root. The
// ancestor is found by lstat too, so a link that resolves to nothing is met as the thing it is and refused rather than
// walked past: a write through it would create whatever it names, anywhere on the disk.
export const resolveWritable = async (root: string, path: string): Promise<Resolved> => {
    const segments = segmentsOf(path);
    if (segments === undefined || segments.length === 0) {
        return { kind: `refused`, why: `invalid path` };
    }
    const abs = join(root, ...segments);
    if ((await entryOf(abs))?.isSymbolicLink() === true) {
        return throughLink(root, abs);
    }
    const real = await realOf(abs);
    if (real !== undefined) {
        return within(root, real) ? { kind: `found`, abs: real } : { kind: `refused`, why: OUTSIDE };
    }
    for (let probe = abs; ; probe = dirname(probe)) {
        // one ancestor at a time, nearest first, stopping at the first that exists
        const entry = await entryOf(probe);
        if (entry !== undefined) {
            // runs once, for the ancestor that ends the walk
            return landingUnder(root, probe, relative(probe, abs), entry);
        }
        if (probe === root || dirname(probe) === probe) {
            return { kind: `refused`, why: OUTSIDE };
        }
    }
};

// The write's landing below the nearest thing that exists on its path: that thing must be a folder, really inside the
// root, and not a link to nothing.
const landingUnder = async (root: string, ancestor: string, rest: string, entry: Stats): Promise<Resolved> => {
    const real = await realOf(ancestor);
    if (real === undefined) {
        return { kind: `refused`, why: entry.isSymbolicLink() ? brokenLink(basename(ancestor)) : `invalid path` };
    }
    if (!within(root, real)) {
        return { kind: `refused`, why: OUTSIDE };
    }
    // An ancestor gone since it was resolved holds nothing to write into.
    const folder = await stat(real).catch(undefinedIfMissing);
    return folder?.isDirectory() === true ? { kind: `found`, abs: join(real, rest) } : { kind: `refused`, why: `not a folder` };
};

// An existing entry to move, copy or delete as itself: a link is the link, never what it points at, so a delete or a
// move never reaches past it. The folder the entry sits in is resolved by its real path, which must be inside the root,
// so the answer has no link above the entry either.
export const resolveEntry = async (root: string, path: string): Promise<Resolved> => {
    const segments = segmentsOf(path);
    const name = segments?.at(-1);
    if (segments === undefined || name === undefined) {
        return { kind: `refused`, why: `invalid path` };
    }
    const folder = await realOf(join(root, ...segments.slice(0, -1)));
    if (folder === undefined) {
        return { kind: `missing` };
    }
    if (!within(root, folder)) {
        return { kind: `refused`, why: OUTSIDE };
    }
    const abs = join(folder, name);
    return (await entryOf(abs)) === undefined ? { kind: `missing` } : { kind: `found`, abs };
};
