import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { undefinedIfMissing } from "@intentic/base/errors";
import { pathExists } from "@intentic/base/fs";
import { gitProcessRunning, type GitRunner } from "@intentic/base/git";
import { commonDirOf, gitDirOf } from "../../store/git/git-dir.js";

/* A CHECKOUT A RESTART CUT OFF (2026-12-26). Writing one takes seconds, and a daemon killed meanwhile left a checkout git
   knows, standing on its conversation's branch, with some of its files: 2,591 of 3,000 in one try. It read as whole, so
   every file not yet written read as deleted and the sync before the next turn committed that onto the branch. A first
   checkout cut off that way could not be made again either, since its folder already stood there.

   Git's own `worktree add` says which it is: it holds the new checkout's record locked, for the reason `initializing`,
   until the last file is written, and writes the index after them all. Where the files are written after it has returned
   (a shared or a narrowed checkout), the record is locked from the start for a reason of our own, taken off at the end.
   Until it is finished nothing in such a checkout is anybody's work, since no turn is given one: nothing of it is
   committed, and its branch is read as a retired one's is. */

const UNFINISHED = "intentic: unfinished";
const GIT_ADDING = "initializing";

/** For `git worktree add --no-checkout`: the checkout is unfinished from the moment its record exists, until markFinished. */
export const UNFINISHED_LOCK = ["--lock", "--reason", UNFINISHED] as const;

// Why an admin dir is locked, empty for no reason given; undefined for one that is not.
const lockReason = async (admin: string): Promise<string | undefined> => (await readFile(join(admin, "locked"), "utf8").catch(undefinedIfMissing))?.trim();

const lockedByAdding = async (admin: string): Promise<boolean> => {
    const reason = await lockReason(admin);
    return reason === UNFINISHED || reason === GIT_ADDING;
};

/** Whether the checkout still lacks files its making had to write. File reads only: asked on every read of a branch. */
export const isUnfinished = async (checkout: string): Promise<boolean> => {
    const admin = await gitDirOf(checkout);
    const reason = admin === undefined ? undefined : await lockReason(admin);
    // Git's own word outlives its making where only the unlocking was cut off, and then the index is there.
    return reason === UNFINISHED || (reason === GIT_ADDING && admin !== undefined && !(await pathExists(join(admin, "index"))));
};

/** Whether git refuses to remove the checkout for a lock only its making put there, never one a person set. */
export const isLockedByAdding = async (checkout: string): Promise<boolean> => {
    const admin = await gitDirOf(checkout);
    return admin !== undefined && (await lockedByAdding(admin));
};

// Both leave a lock a person set as it is.
export const markUnfinished = async (checkout: string): Promise<void> => {
    const admin = await gitDirOf(checkout);
    if (admin !== undefined && (await lockReason(admin)) === undefined) {
        await writeFile(join(admin, "locked"), UNFINISHED);
    }
};

export const markFinished = async (checkout: string): Promise<void> => {
    const admin = await gitDirOf(checkout);
    if (admin !== undefined && (await lockedByAdding(admin))) {
        await rm(join(admin, "locked"), { force: true });
    }
};

const ORPHAN_POLL_MS = 250;
const ORPHAN_POLLS = 40;

// Whether a git still names the checkout after ten seconds of asking: one that outlived the daemon that started it goes on
// writing, and any other that reads the checkout meanwhile is gone in a moment. Undefined where it cannot be told.
const stillWritten = async (checkout: string): Promise<boolean | undefined> => {
    // allow(product-polling): a git its dead daemon started is no child of this process, so its exit has no event in Node (no pidfd); asked only of a cut-off checkout, ten seconds at most.
    for (let polls = 1; polls < ORPHAN_POLLS; polls += 1) {
        const running = await gitProcessRunning("/proc", checkout);
        if (running !== true) {
            return running;
        }
        await sleep(ORPHAN_POLL_MS);
    }
    return gitProcessRunning("/proc", checkout);
};

/** `whole` as it was found, `finished` now, or `gone`: a git that outlived its daemon takes the checkout it was making away
 *  again once it finds nobody reads what it says. */
export type Finishing = "whole" | "finished" | "gone";

/**
 * Writes what an unfinished checkout still lacks, over whatever was cut off halfway. The folders a narrowed one leaves out
 * stay out. The caller holds the lock such a checkout is made under, and makes a `gone` one again. Throws when it cannot be
 * finished, so that no turn starts in it.
 */
export const finishCheckout = async (checkout: string, git: GitRunner): Promise<Finishing> => {
    const admin = await gitDirOf(checkout);
    if (admin === undefined) {
        return "gone";
    }
    if (!(await lockedByAdding(admin))) {
        return "whole";
    }
    // Even with every file there: a git still making it may be about to take it away.
    const written = await stillWritten(checkout);
    if ((await gitDirOf(checkout)) === undefined) {
        return "gone";
    }
    const unfinished = await isUnfinished(checkout);
    if (unfinished && written === true) {
        throw new Error(`${checkout} is still being written by a git that outlived a restart; try again in a moment`);
    }
    if (unfinished) {
        if (written === false) {
            // The killed git's own, too young for the runner to call stale (git/locks.ts), and nothing is left to hold it.
            await rm(join(admin, "index.lock"), { force: true });
        }
        // By its commit: on a branch that is not there, `reset --hard` empties the checkout and calls it done.
        const head = (await git(checkout, ["rev-parse", "--verify", "HEAD^{commit}"])).stdout.trim();
        await git(checkout, ["-c", "checkout.workers=4", "reset", "--hard", "--no-recurse-submodules", "-q", head]);
    }
    await markFinished(checkout);
    return unfinished ? "finished" : "whole";
};

/**
 * Unlocks the records in `main`'s repository whose making was cut off and whose checkout is gone since, so `git worktree
 * prune` drops them and a new one can take the place. Locked, they held their branch and their path for good.
 */
export const releaseGoneCheckouts = async (main: string): Promise<void> => {
    const gitDir = await gitDirOf(main);
    if (gitDir === undefined) {
        return;
    }
    const admins = join(await commonDirOf(gitDir), "worktrees");
    for (const name of (await readdir(admins).catch(undefinedIfMissing)) ?? []) {
        const admin = join(admins, name);
        if (!(await lockedByAdding(admin))) {
            continue;
        }
        const pointer = ((await readFile(join(admin, "gitdir"), "utf8").catch(undefinedIfMissing)) ?? "").trim();
        // One that names no checkout yet is being made this moment.
        if (pointer !== "" && !(await pathExists(resolve(admin, pointer)))) {
            await rm(join(admin, "locked"), { force: true });
        }
    }
};
