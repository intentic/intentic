import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { mapPool } from "@intentic/base/async";
import { pathExists } from "@intentic/base/fs";
import type { GitRunner } from "@intentic/base/git";
import { withPrivateIndex } from "../../../git/git.js";
import { markFinished, markUnfinished } from "../../../workspace/layout/unfinished-checkout.js";
import { CHECKOUT_WORKERS } from "./shared-checkout.js";

// A FOLDER WHERE A CHECKOUT BELONGS IS NOT YET A CHECKOUT. Where root records a nested repo as a submodule, checking root
// out makes git put an empty folder at its path. Until 2026-12-26 rebuilding a retired conversation took that folder for
// a checkout that had only lost its link: it got its link and its index back and none of its files, so every one read as
// deleted, and the sync before the turn committed that onto the branch. One sandbox made nine such commits in three days,
// each of which would have deleted the whole repository had it landed.

/** Whether nothing of a checkout stands at `target`: no folder, or an empty one, either of which `git worktree add` takes. */
export const isVacant = async (target: string): Promise<boolean> => {
    try {
        return (await readdir(target)).length === 0;
    } catch {
        // allow(silent-catch): a file there, or a folder that cannot be read, is not free to build on, and what tries says why.
        return !(await pathExists(target));
    }
};

// One plain file or link of `ls-files -t -s -c -d`: `H` for each the checkout should hold, and `R` for it again where
// nothing stands. Neither a path a sparse checkout leaves out (`S`) nor a gitlink, whose folder is another checkout's.
const FILE = /^([HR]) 1[02]0\d{3} [0-9a-f]+ 0\t(.+)$/su;

const REMOVED_AT_ONCE = 16;

/**
 * Writes HEAD's files into a linked checkout that holds none of them, and answers whether it had to. What a failed
 * rebuild leaves is such a folder: empty but for the mirrors linked into it, the nested checkouts inside it, or what a
 * turn wrote there meanwhile, all of which stay. A checkout holding any of its files is left as the agent made it.
 * Throws, with nothing written, when a file stands where one of them goes.
 */
export const refillCheckout = async (target: string, git: GitRunner): Promise<boolean> => {
    const listed = (await git(target, ["ls-files", "-t", "-s", "-c", "-d", "-z"])).stdout.split("\0").map((line) => FILE.exec(line));
    const tracked = listed.filter((entry) => entry?.[1] === "H").length;
    const missing = listed.flatMap((entry) => (entry?.[1] === "R" && entry[2] !== undefined ? [entry[2]] : []));
    if (tracked === 0 || missing.length < tracked) {
        return false;
    }
    // From an empty index git checks every path before it writes one; from the checkout's own it would write none, as that
    // already holds them. The checkout's own stays as it is, so a failure here is met again as it was.
    await withPrivateIndex((env) => git(target, ["read-tree", "-n", "-mu", "HEAD"], env));
    // Only once nothing stands in the way: an unfinished checkout is finished over whatever does.
    await markUnfinished(target);
    try {
        await withPrivateIndex((env) => git(target, [...CHECKOUT_WORKERS, "read-tree", "-mu", "HEAD"], env));
    } catch (error) {
        // A write that stopped halfway (a full disk) must not pass for a checkout holding some of its files next time.
        // allow(silent-catch): the failure worth telling is the one rethrown.
        await mapPool(missing, REMOVED_AT_ONCE, (path) => rm(join(target, path), { force: true }).catch(() => undefined));
        await markFinished(target);
        throw error;
    }
    await markFinished(target);
    return true;
};
