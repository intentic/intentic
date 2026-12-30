import { constants } from "node:fs";
import { chmod, copyFile, mkdir, stat, statfs } from "node:fs/promises";
import { dirname, join } from "node:path";
import { mapPool } from "@intentic/base/async";
import type { GitRunner } from "@intentic/base/git";
import { headSha } from "../../../git/changes/changes.js";
import { markFinished, UNFINISHED_LOCK } from "../../../workspace/layout/unfinished-checkout.js";
import type { Fill } from "./checkout-fills.js";

// A CHECKOUT THAT SHARES ITS FILES' BLOCKS WITH THE MAIN ONE (2026-12-22). Every conversation gets a full copy of each
// repository it works in, and nearly all of it is what the main checkout holds already: measured that day on four
// checkouts of this repository, 254 MB each, 1,017 MB together and 301 MB once equal blocks were shared. Where the
// filesystem can share them (XFS, which Intentic OS and new engines on Windows use, and Btrfs), a file of the new checkout
// is a clone of the main one's: 13 MB of new space for a checkout instead of 254, and a write to either copies only the
// blocks it touches. ext4 cannot, and gets the same `git worktree add` as before.
//
// GIT DECIDES WHAT IS RIGHT, NOT THE CLONE. A file is cloned when both indexes name the same blob at its path. Then git
// hashes every cloned file against the new index (`update-index --refresh`) and writes what is missing or differs
// (`checkout-index`): a file someone had edited in the main checkout, one written while it was cloned, one that could not
// be cloned at all. So a clone that goes wrong anywhere costs the space it would have saved and nothing else.

// Files are written out by four processes instead of one, since every other land, sync and turn open of that repository
// waits on its lock meanwhile. Measured on 2026-12-22 on 18,119 files, load average 76: median 3.18 s with one, 1.77 s
// with four, for 4% more CPU. Under 100 files git writes them itself.
export const CHECKOUT_WORKERS = ["-c", "checkout.workers=4"] as const;

// statfs(2)'s magic numbers of the filesystems that share blocks between files.
const SHARES_BLOCKS: ReadonlySet<number> = new Set([0x58_46_53_42, 0x91_23_68_3e]);

const CLONES_AT_ONCE = 16;
// A filesystem made without the feature refuses every clone alike; so many refusals with none made is that.
const REFUSALS_BEFORE_GIVING_UP = 32;

export interface Sharing {
    // Whether a file under `from` can be cloned to one under `to`.
    readonly can: (from: string, to: string) => Promise<boolean>;
    readonly clone: (from: string, to: string) => Promise<void>;
}

const canShare = async (from: string, to: string): Promise<boolean> => {
    try {
        const [left, right, filesystem] = await Promise.all([stat(from), stat(to), statfs(to)]);
        return left.dev === right.dev && SHARES_BLOCKS.has(filesystem.type);
    } catch {
        // a folder that cannot be read is no place to clone from; git says what is wrong with it.
        return false;
    }
};

const BLOCKS: Sharing = { can: canShare, clone: (from, to) => copyFile(from, to, constants.COPYFILE_FICLONE_FORCE) };

// An index's plain files by path, each as `<mode> <blob>`; links and submodules are git's to make.
const plainFiles = async (checkout: string, git: GitRunner): Promise<Map<string, string>> => {
    const { stdout } = await git(checkout, ["ls-files", "-s", "-z"]);
    const files = new Map<string, string>();
    for (const line of stdout.split("\0")) {
        const entry = /^(100(?:644|755) [0-9a-f]+) 0\t(.+)$/su.exec(line);
        if (entry?.[1] !== undefined && entry[2] !== undefined) {
            files.set(entry[2], entry[1]);
        }
    }
    return files;
};

const cloneShared = async (main: string, target: string, git: GitRunner, sharing: Sharing): Promise<void> => {
    const [wanted, held] = await Promise.all([plainFiles(target, git), plainFiles(main, git)]);
    const shared = [...wanted].filter(([path, blob]) => held.get(path) === blob);
    for (const dir of new Set(shared.map(([path]) => dirname(join(target, path))))) {
        await mkdir(dir, { recursive: true });
    }
    let cloned = 0;
    let refused = 0;
    await mapPool(shared, CLONES_AT_ONCE, async ([path, blob]) => {
        if (cloned === 0 && refused >= REFUSALS_BEFORE_GIVING_UP) {
            return;
        }
        const to = join(target, path);
        try {
            await sharing.clone(join(main, path), to);
            // The bit git recorded, not the one on the main checkout's disk, which the daemon's git leaves alone.
            await chmod(to, blob.startsWith("100755") ? 0o755 : 0o644);
            cloned += 1;
        } catch {
            // deleted or replaced in the main checkout, or not clonable: git writes it below.
            refused += 1;
        }
    });
};

const writeShared = async (main: string, target: string, commit: string, git: GitRunner, sharing: Sharing): Promise<void> => {
    await git(target, ["read-tree", commit]);
    // whatever stopped it, checkout-index below writes every file that is not there.
    await cloneShared(main, target, git, sharing).catch(() => undefined);
    // it exits 1 to say a file differs, which the next line puts right.
    await git(target, ["update-index", "-q", "--ignore-missing", "--refresh"]).catch(() => undefined);
    await git(target, [...CHECKOUT_WORKERS, "checkout-index", "-a", "-f", "-u", "-q"]);
};

/** A checkout's files and index made those of `commit`, whatever of either stands. */
export const resetTo = async (target: string, commit: string, git: GitRunner): Promise<void> => {
    await git(target, [...CHECKOUT_WORKERS, "reset", "--hard", "--no-recurse-submodules", "-q", commit]);
};

/**
 * Writes the files of `commit` into `target`, an empty folder that is no checkout, and the index `git` keeps for it
 * (spare-checkouts.ts). By one process: nobody waits for them.
 */
export const writeAlone = async (main: string, target: string, commit: string, git: GitRunner): Promise<void> => {
    if (await BLOCKS.can(main, target)) {
        await writeShared(main, target, commit, git, BLOCKS);
        return;
    }
    await git(target, ["read-tree", commit]);
    await git(target, ["-c", "checkout.workers=1", "checkout-index", "-a", "-f", "-u", "-q"]);
};

/**
 * `git worktree add <args>` in the repository's `main` checkout, `target` among the args, up to the files: its record
 * made, marked unfinished until the answer has run, which has `write` write them for the commit it is handed. No
 * post-checkout hook, as the daemon's git runs none (GIT_HOOKS_OFF).
 */
export const placeWorktree = async (main: string, target: string, args: readonly string[], git: GitRunner, write: (head: string) => Promise<void>): Promise<Fill> => {
    await git(main, ["worktree", "add", "--no-checkout", ...UNFINISHED_LOCK, ...args]);
    return async () => {
        try {
            const head = await headSha(target, git);
            if (head === undefined) {
                throw new Error(`${target} was made at no commit`);
            }
            await write(head);
            await markFinished(target);
        } catch (error) {
            // As `worktree add` leaves nothing behind when it fails halfway.
            // what could not be written is the failure worth telling, not what could not be removed after it.
            await git(main, ["worktree", "remove", "--force", "--force", target]).catch(() => undefined);
            throw error;
        }
    };
};

// Whether the files of a checkout at `target` can share main's blocks. Its own folder is not there yet; the one it goes
// into, made here, is on the same filesystem.
const sharesWith = async (main: string, target: string, sharing: Sharing): Promise<boolean> => {
    const parent = dirname(target);
    await mkdir(parent, { recursive: true });
    return sharing.can(main, parent);
};

/**
 * placeWorktree, whose files share main's blocks where they can, else as `worktree add` itself writes them. `spare` may
 * fill it for the commit it is handed from files written before (spare-checkouts.ts), and answers whether it did.
 */
export const placeWorktreeShared = async (
    main: string,
    target: string,
    args: readonly string[],
    git: GitRunner,
    sharing: Sharing = BLOCKS,
    spare?: (head: string) => Promise<boolean>,
): Promise<Fill> => {
    const shares = await sharesWith(main, target, sharing);
    return placeWorktree(main, target, args, git, async (head) => {
        if ((await spare?.(head)) !== true) {
            await (shares ? writeShared(main, target, head, git, sharing) : resetTo(target, head, git));
        }
    });
};

/** `git worktree add <args>` whole, its files sharing main's blocks where they can. */
export const addWorktreeShared = async (main: string, target: string, args: readonly string[], git: GitRunner): Promise<void> => {
    if (await sharesWith(main, target, BLOCKS)) {
        await (await placeWorktreeShared(main, target, args, git))();
        return;
    }
    await git(main, [...CHECKOUT_WORKERS, "worktree", "add", ...args]);
};
