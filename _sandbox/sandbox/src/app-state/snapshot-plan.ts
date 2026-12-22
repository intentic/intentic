import { entryKey, sameEntry, type TreeEntry } from "./app-state-tree.js";

/* HOW A SNAPSHOT IS MADE (2026-12-07). Each snapshot lists a whole tree, but a file unchanged since the snapshot before it
 * is that snapshot's copy, named again (`reuse`), rather than a copy of its own: a snapshot costs the files that changed.
 * A changed file is copied, never linked to the live file, since apps rewrite their databases in place and a link would
 * rewrite the snapshot with them. The copy asks for a reflink, which
 * shares the blocks until either side writes: XFS (Intentic OS's root, and so its Docker volumes) gives one, ext4
 * copies. Until 2026-12-22 each snapshot was a tree on disk whose unchanged files were hard links (rsync's --link-dest):
 * 6,800 links and 1,100 folders made before a turn could start, and as many removed for the snapshot retention dropped,
 * for the handful of files a turn changes. Measured and argued in the sandbox README's app-state section. */

// A file, folder or link as a snapshot holds it: `ino` is the stored copy's inode (0 for folders and links), which is how
// retention counts a file shared by several snapshots once. `object` names that copy in the store's `objects/`; a file
// without one is in the tree of a snapshot taken before copies were shared (snapshot-store.ts copyOf).
export interface StoredEntry extends TreeEntry {
    readonly ino: number;
    readonly object?: string;
}

export interface SnapshotStep {
    readonly entry: TreeEntry;
    // `reuse` names the previous snapshot's copy, `copy` reads the live file; a folder or link is only written down.
    readonly action: "note" | "reuse" | "copy";
    // The previous snapshot's entry where it is the same one, whatever its kind.
    readonly from?: StoredEntry;
}

export interface SnapshotPlan {
    // False when the live state is entry for entry what the previous snapshot holds: no new snapshot is needed.
    readonly changed: boolean;
    readonly steps: readonly SnapshotStep[];
    readonly reused: number;
    readonly copied: number;
    // What the copies will read, by the sizes the walk saw.
    readonly copyBytes: number;
}

// `live` comes parents first (walkRoot), and so do the steps.
export const planSnapshot = (live: readonly TreeEntry[], previous: readonly StoredEntry[] | undefined): SnapshotPlan => {
    const before = new Map((previous ?? []).map((entry) => [entryKey(entry), entry]));
    let changed = previous === undefined || previous.length !== live.length;
    let reused = 0;
    let copied = 0;
    let copyBytes = 0;
    const steps = live.map((entry): SnapshotStep => {
        const was = before.get(entryKey(entry));
        const same = was !== undefined && sameEntry(was, entry);
        changed ||= !same;
        if (entry.kind !== "file") {
            return same ? { entry, action: "note", from: was } : { entry, action: "note" };
        }
        if (same && was.ino !== 0) {
            reused += 1;
            return { entry, action: "reuse", from: was };
        }
        copied += 1;
        copyBytes += entry.size;
        return { entry, action: "copy" };
    });
    return { changed, steps, reused, copied, copyBytes };
};
