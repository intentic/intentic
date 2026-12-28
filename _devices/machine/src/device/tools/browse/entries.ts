import { lstat, stat } from "node:fs/promises";
import { basename, dirname, sep } from "node:path";
import { isInside } from "@intentic/base/contained";
import type { ComputerEntry } from "@intentic/sandbox-contract/schemas/computer-files";
import { type Fence, realPathOf } from "../../policy.js";

// ONE NAME IN A FOLDER, as a person browsing this computer is told of it: what it is, how big and how old, whether the
// computer's own file manager would show it, and whether this device keeps the sandbox out of it. What is closed is
// named, since its folder is open, and nothing else is said of it.

// Windows' own marks in a home folder, which its Explorer hides by an attribute no name says.
const WINDOWS_HIDDEN = /^(?:appdata|ntuser\..*|desktop\.ini|thumbs\.db|\$.*|system volume information|msocache)$/i;
// Links Windows keeps where XP had folders ("My Documents" → Documents), each closed to everyone.
const WINDOWS_LEGACY = /^(?:application data|cookies|local settings|my documents|nethood|printhood|recent|sendto|start menu|templates)$/i;

export const isHiddenName = (name: string, link: boolean, platform: NodeJS.Platform = process.platform): boolean =>
    name.startsWith(".") ||
    (platform === "win32" && (WINDOWS_HIDDEN.test(name) || (link && WINDOWS_LEGACY.test(name)))) ||
    (platform === "darwin" && name === "Library");

/** What is at `path`, a real path but for its own last name; undefined where it went since it was named. */
export const entryAt = async (path: string, fence: Fence): Promise<ComputerEntry | undefined> => {
    const name = basename(path);
    // deleted between the listing and this look
    const own = await lstat(path).catch(() => undefined);
    if (own === undefined) {
        return undefined;
    }
    const link = own.isSymbolicLink();
    const said: ComputerEntry = { name, path, kind: "other", ...(isHiddenName(name, link) ? { hidden: true } : {}) };
    // a link whose way cannot be followed leads nowhere
    const real = link ? await realPathOf(path).catch(() => undefined) : path;
    if (real !== undefined && !fence.allows(real)) {
        return { ...said, ...(link ? {} : { kind: own.isDirectory() ? "folder" : "file" }), closed: true };
    }
    // a link to something that is gone
    const info = link ? await stat(path).catch(() => undefined) : own;
    if (info?.isDirectory() === true) {
        return { ...said, kind: "folder", modifiedAt: info.mtimeMs };
    }
    return info?.isFile() === true ? { ...said, kind: "file", size: info.size, modifiedAt: info.mtimeMs } : said;
};

/** A folder by its own name, or the whole of a drive's or a file system's root, which has none. */
export const folderName = (path: string): string => basename(path) || path;

/** The allowed folder a real path is under: the outermost, so the way down starts where the owner's own list does. */
export const rootOver = (path: string, fence: Fence): string | undefined =>
    fence.roots.filter((root) => isInside(root, path)).toSorted((a, b) => a.length - b.length)[0];

/** Every folder from `root` down to `path`, both included. */
export const wayDown = (root: string, path: string): string[] => {
    const way = [path];
    for (let at = path; at !== root && dirname(at) !== at; at = dirname(at)) {
        way.unshift(dirname(at));
    }
    return way;
};

/** `path` from its allowed folder down, as this computer writes it; the folder's own name leads where several are allowed. */
export const placeUnder = (path: string, fence: Fence): string => {
    const root = rootOver(path, fence);
    if (root === undefined) {
        return path;
    }
    const below = wayDown(root, path).slice(1).map(folderName);
    return (below.length === 0 || fence.roots.length > 1 ? [folderName(root), ...below] : below).join(sep);
};
