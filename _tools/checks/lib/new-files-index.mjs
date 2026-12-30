// The index a check run reads the tree by, new files included. Shared by the turn's check (scripts/verify/verify-turn.mjs)
// and a run by hand (run.mjs), so the two read the same tree.
import { spawnSync } from "node:child_process";
import { copyFileSync, statSync, utimesSync } from "node:fs";
import { join, resolve } from "node:path";

const git = (root, args, env = process.env) => spawnSync("git", args, { cwd: root, encoding: "utf8", env, maxBuffer: 64 * 1024 * 1024 });

/** The untracked, unignored files of a checkout; none when git cannot say. */
export const newFiles = (root) => {
    const listed = git(root, ["ls-files", "--others", "--exclude-standard", "-z"]);
    return listed.status === 0 ? listed.stdout.split("\0").filter(Boolean) : [];
};

/**
 * A throwaway copy of the checkout's index that also lists every untracked, unignored file, as intent-to-add; undefined
 * when git cannot build one. Most checks find their files with `git ls-files`, and a file a turn created stays untracked
 * until the work is committed, so without this the checks would read the change minus everything new in it, which is
 * where a change adds most (2026-12-22: four agents reported new files clean that a run by hand had never read). A copy,
 * so the checkout's own index, which is the agent's and the land's, is never touched.
 * It also lists scratch the sandbox keeps out of a land (a log, a new hidden folder), which can surface here as a
 * finding nobody will push.
 */
export const indexWithNewFiles = (root, dir) => {
    const own = git(root, ["rev-parse", "--git-path", "index"]);
    if (own.status !== 0) {
        return undefined;
    }
    const copy = join(dir, "index");
    try {
        // With the index's own time, to the second (as @intentic/base copyIndex, whose build the checks cannot wait for): the
        // change is diffed through this copy (tree.mjs movedSince), and git doubts an edit made in that second by it alone.
        const from = resolve(root, own.stdout.trim());
        const second = Number(statSync(from, { bigint: true }).mtimeNs / 1_000_000_000n);
        copyFileSync(from, copy);
        utimesSync(copy, second, second);
    } catch {
        // a checkout with no index yet (nothing ever added) is read through git's own listing
        return undefined;
    }
    const added = git(root, ["add", "--intent-to-add", "--", "."], { ...process.env, GIT_INDEX_FILE: copy });
    return added.status === 0 ? copy : undefined;
};
