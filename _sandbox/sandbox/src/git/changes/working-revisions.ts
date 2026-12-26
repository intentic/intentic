import { createHash } from "node:crypto";
import { lstat } from "node:fs/promises";
import { mapPool } from "@intentic/base/async";
import type { GitChange, WorkingChange } from "@intentic/sandbox-contract/schemas/git/git";
import type { Side, Sides } from "./code-counts.js";

// Which version of its diff each row of the working-tree review shows (`revision`), so a diff the editor has read stays
// good until that file moves. The review is read again at nearly every write anyone makes in the workspace, and without
// this each of those threw away every diff read ahead: on a busy workspace none was ever in hand when a row was pressed.
//
// A side in git is its blob name, which the status already said. A side on disk is what a stat says of it: nothing is
// read, at the price of a rewrite with the same bytes reading as moved. The link itself, not what it leads to, since the
// diff shows a link as its own text. ctime with mtime, for a copy that brings an old mtime with it.

const BLOB_NAME = /^(?:[0-9a-f]{40}|[0-9a-f]{64})(?::.+)?$/su;

const nameOf = async (side: Side): Promise<string | undefined> => {
    if (side.kind === "absent") {
        return "-";
    }
    if (side.kind === "blob") {
        // An index entry git did not name is a place, not a version: whatever is staged there next reads the same.
        return BLOB_NAME.test(side.id) ? side.id : undefined;
    }
    // a file gone since the scan has no version, which the next scan says too.
    const stat = await lstat(side.abs).catch(() => undefined);
    return stat === undefined ? undefined : `s:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}:${stat.ino}`;
};

const STAT_LANES = 16;

/** The rows, each with its revision where both its sides have one. */
export const withRevisions = async (changes: readonly GitChange[], sidesOf: (change: GitChange) => Sides): Promise<WorkingChange[]> => {
    const revisions = new Map<GitChange, string>();
    await mapPool(changes, STAT_LANES, async (change) => {
        const sides = sidesOf(change);
        const [before, after] = await Promise.all([nameOf(sides.before), nameOf(sides.after)]);
        if (before !== undefined && after !== undefined) {
            revisions.set(change, createHash("sha1").update(`${before}\u0000${after}`).digest("hex").slice(0, 16));
        }
    });
    return changes.map((change) => {
        const revision = revisions.get(change);
        return revision === undefined ? change : { ...change, revision };
    });
};
