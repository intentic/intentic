// WHERE THE DEAD-CODE CHECK KEEPS KNIP'S CACHE: each file's analysis kept against its stat, the glob listing too, so an
// added, changed or removed file is read again and nothing else is. Measured 2026-12-15 on this repository: 14.6 s cold,
// 4.8 s warm, the same report byte for byte.
//
// In the checkout's node_modules, which no other checkout shares (each has its own overlay), in a folder of this tree's
// own. A base snapshot is lent the checkout's node_modules (scripts/verify/check-snapshot.mjs), and through those links
// its imports of a workspace package land on the checkout's files, which knip then saves as having no imports and no
// exports, never having parsed them, against their current stat. When both trees shared one cache, the checkout's next
// run believed those entries, and everything reached only through them (an app's main.ts, a package's index.ts) read as
// unused: 285 files on 2026-12-15.
import { createHash } from "node:crypto";
import { readdirSync, rmSync } from "node:fs";
import { join } from "node:path";

const SHARED = `node_modules/.cache/knip`;

/** The folder knip's cache lives in for the tree at `root`. */
export const knipCacheOf = (root) => join(root, SHARED, createHash(`sha1`).update(root).digest(`hex`).slice(0, 12));

/** Removes the one cache all trees shared before (files straight in the folder, up to 200 MB), which no run reads now. */
export const dropSharedCache = (root) => {
    let entries = [];
    try {
        entries = readdirSync(join(root, SHARED), { withFileTypes: true });
    } catch (error) {
        // No cache folder yet is nothing to remove; anything else is a fault worth seeing.
        if (error?.code === `ENOENT`) {
            return;
        }
        throw error;
    }
    for (const entry of entries.filter((one) => one.isFile())) {
        rmSync(join(root, SHARED, entry.name), { force: true });
    }
};
