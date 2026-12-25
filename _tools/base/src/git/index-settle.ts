import { linkSync, renameSync, statSync, unlinkSync } from "node:fs";
import { copyFile, readFile, rm, utimes } from "node:fs/promises";
import { join, resolve } from "node:path";
import { errnoCode } from "../errors.js";
import type { GitRunner } from "./runner.js";

// The checkout's index: under its `.git` directory, or under the one a linked worktree's `.git` file names. Git says where
// it is for a folder that has neither, one inside a checkout.
const indexPathOf = async (git: GitRunner, dir: string): Promise<string> => {
    const entry = join(dir, ".git");
    try {
        const named = /^gitdir:\s*(.+)$/m.exec(await readFile(entry, "utf8"))?.[1]?.trim();
        if (named !== undefined) {
            return join(resolve(dir, named), "index");
        }
    } catch (error) {
        if (errnoCode(error) === "EISDIR") {
            return join(entry, "index");
        }
    }
    return (await git(dir, ["rev-parse", "--path-format=absolute", "--git-path", "index"])).stdout.trim();
};

// Refreshes a copy of the checkout's index and puts it in place under index.lock, held for that swap alone. A status that
// writes the index itself holds the lock while it compares the tree, and this one runs about a second into every turn: an
// agent's `git commit` met it and failed on "index.lock: File exists" (read 2026-12-23, in a test of ours that failed for
// two conversations). An index anything else wrote meanwhile, or holds now, is left as it is, and answers false.
export const settleOnCopy = async (git: GitRunner, dir: string): Promise<boolean> => {
    const index = await indexPathOf(git, dir);
    const copy = `${index}.settle.${process.pid}`;
    const lock = `${index}.lock`;
    const before = statSync(index, { bigint: true });
    try {
        await copyFile(index, copy);
        // Git tells racy entries by the index file's own time, so the copy keeps it, to the second at the latest.
        const second = Number(before.mtimeNs / 1_000_000_000n);
        await utimes(copy, second, second);
        await git(dir, ["status", "--porcelain", "-uno"], { GIT_INDEX_FILE: copy });
        // Nothing awaited from here on, so the lock is held for three calls.
        linkSync(copy, lock);
        const now = statSync(index, { bigint: true });
        if (now.ino !== before.ino || now.mtimeNs !== before.mtimeNs || now.size !== before.size) {
            unlinkSync(lock);
            return false;
        }
        renameSync(lock, index);
        return true;
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") {
            return false;
        }
        throw error;
    } finally {
        await rm(copy, { force: true });
    }
};
