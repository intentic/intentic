import { entryKey, sameEntry, type TreeEntry } from "./app-state-tree.js";

/* WHAT A RESTORE CHANGES. The live tree is made entry for entry what the snapshot holds, judged by the same rule a
 * snapshot uses to call a file unchanged. Only what a snapshot takes is touched: a cache folder the walk leaves out is
 * neither removed nor put back, unless the folder holding it goes. */

export interface RestorePlan<Entry extends TreeEntry = TreeEntry> {
    // Live entries to delete, deepest first; none lies under another, since removing a folder takes what is in it.
    readonly remove: readonly TreeEntry[];
    // How many live entries go, the contents of removed folders included.
    readonly gone: number;
    // Snapshot entries to put back, parents first: folders made, files copied over, links made again.
    readonly create: readonly Entry[];
    // Folders that stay but whose mode or owner moved.
    readonly settle: readonly Entry[];
    readonly unchanged: number;
}

const depthOf = (path: string): number => path.split("/").length;

// Whether `path` is `folder` or lies inside it.
const under = (path: string, folder: string): boolean => path === folder || path.startsWith(`${folder}/`);

export const planRestore = <Entry extends TreeEntry>(snapshot: readonly Entry[], live: readonly TreeEntry[]): RestorePlan<Entry> => {
    const held = new Map(snapshot.map((entry) => [entryKey(entry), entry]));
    const standing = new Map(live.map((entry) => [entryKey(entry), entry]));
    const removing: TreeEntry[] = [];
    const settle: Entry[] = [];
    let unchanged = 0;
    for (const entry of live) {
        const was = held.get(entryKey(entry));
        if (was === undefined || was.kind !== entry.kind || (was.kind === "symlink" && was.target !== entry.target)) {
            removing.push(entry);
        } else if (sameEntry(was, entry)) {
            unchanged += 1;
        } else if (was.kind !== "file") {
            // A folder or link that only changed mode or owner; a changed file is copied over by `create`.
            settle.push(was);
        }
    }
    const removed = new Set(removing.map(entryKey));
    // A file is put back where it is missing, where something else stood, or where it differs.
    const create = snapshot.filter((entry) => {
        const now = standing.get(entryKey(entry));
        return now === undefined || removed.has(entryKey(entry)) || (entry.kind === "file" && !sameEntry(entry, now));
    });
    // Deepest first, then drop whatever a removed folder above it takes anyway.
    const folders = removing.filter((entry) => entry.kind === "dir");
    const remove = removing
        .filter((entry) => !folders.some((folder) => folder !== entry && folder.root === entry.root && under(entry.path, folder.path)))
        .toSorted((a, b) => depthOf(b.path) - depthOf(a.path));
    const gone = live.filter((entry) => remove.some((top) => top.root === entry.root && under(entry.path, top.path))).length;
    return { remove, gone, create, settle, unchanged };
};
