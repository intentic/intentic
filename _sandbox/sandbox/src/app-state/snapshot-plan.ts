import { entryKey, sameEntry, type TreeEntry } from "./app-state-tree.js";

/* HOW A SNAPSHOT IS MADE (2026-12-07). Each snapshot is a whole tree, but a file unchanged since the snapshot before it is
 * a hard link to that snapshot's copy rather than a copy of its own (rsync's --link-dest): a snapshot costs the files
 * that changed plus one directory entry per file. A changed file is copied, never linked to the live file, since apps
 * rewrite their databases in place and a link would rewrite the snapshot with them. The copy asks for a reflink, which
 * shares the blocks until either side writes: XFS (Intentic OS's root, and so its Docker volumes) gives one, ext4
 * copies. Measured and argued in the sandbox README's app-state section. */

// A file, folder or link as a snapshot holds it: `ino` is the stored copy's inode (0 for folders and links), which is how
// retention counts a file shared by several snapshots once.
export interface StoredEntry extends TreeEntry {
    readonly ino: number;
}

export interface SnapshotStep {
    readonly entry: TreeEntry;
    // `link` reuses the previous snapshot's copy, `copy` reads the live file.
    readonly action: "mkdir" | "symlink" | "link" | "copy";
    readonly from?: StoredEntry;
}

export interface SnapshotPlan {
    // False when the live state is entry for entry what the previous snapshot holds: no new snapshot is needed.
    readonly changed: boolean;
    readonly steps: readonly SnapshotStep[];
    readonly linked: number;
    readonly copied: number;
    // What the copies will read, by the sizes the walk saw.
    readonly copyBytes: number;
}

// `live` comes parents first (walkRoot), and so do the steps.
export const planSnapshot = (live: readonly TreeEntry[], previous: readonly StoredEntry[] | undefined): SnapshotPlan => {
    const before = new Map((previous ?? []).map((entry) => [entryKey(entry), entry]));
    let changed = previous === undefined || previous.length !== live.length;
    let linked = 0;
    let copied = 0;
    let copyBytes = 0;
    const steps = live.map((entry): SnapshotStep => {
        const was = before.get(entryKey(entry));
        const same = was !== undefined && sameEntry(was, entry);
        changed ||= !same;
        if (entry.kind === "dir") {
            return { entry, action: "mkdir" };
        }
        if (entry.kind === "symlink") {
            return { entry, action: "symlink" };
        }
        if (same && was.ino !== 0) {
            linked += 1;
            return { entry, action: "link", from: was };
        }
        copied += 1;
        copyBytes += entry.size;
        return { entry, action: "copy" };
    });
    return { changed, steps, linked, copied, copyBytes };
};
