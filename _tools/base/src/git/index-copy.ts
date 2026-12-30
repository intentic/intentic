import type { BigIntStats } from "node:fs";
import { copyFile, readFile, stat, utimes } from "node:fs/promises";
import { join, resolve } from "node:path";
import { errnoCode } from "../errors.js";
import type { GitRunner } from "./runner.js";

// A COPY OF A CHECKOUT'S INDEX, for a git command to work in while the checkout's own stays as it is. It knows each file by
// the time and size git last saw it with, so the command reads the files that moved since; an index made from a commit
// knows none, and has it read and hash them all.

// The checkout's index: under its `.git` directory, or under the one a linked worktree's `.git` file names. Git says where
// it is for a folder that has neither, one inside a checkout.
export const indexPathOf = async (git: GitRunner, dir: string): Promise<string> => {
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

/**
 * Copies `index` to `copy` with its time, answering what `index` was as the copy began. Git tells racy entries (a file
 * edited in the second its index was written) by the index file's own time: under a later one, a same-size edit made in
 * that second is never seen. The time kept is the whole second, at the latest the index's own.
 */
export const copyIndex = async (index: string, copy: string): Promise<BigIntStats> => {
    const before = await stat(index, { bigint: true });
    await copyFile(index, copy);
    const second = Number(before.mtimeNs / 1_000_000_000n);
    await utimes(copy, second, second);
    return before;
};
