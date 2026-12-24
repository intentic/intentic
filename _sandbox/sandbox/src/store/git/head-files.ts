import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { errnoCode, undefinedIfMissing } from "@intentic/base/errors";
import { readRegularFile } from "../plain-files/regular-file.js";
import { commonDirOf, gitDirOf } from "./git-dir.js";

// HEAD'S SHA, AND A BRANCH'S, OFF THE FILES GIT KEEPS THEM IN, for the readers that ask it of every repo at every tool
// call (the mid-turn catch-up, the land standing) and of every conversation on every roster read. The feed keeps a
// reading per change it counts in the checkout, but the workspace's own checkout counts a change at nearly every write
// anyone makes in it, so its HEAD went to git about fifteen times a minute (2026-11-24). What git itself reads: HEAD,
// the loose ref it names, else packed-refs. Anything this does not know how to read (a symbolic ref chain, a reftable
// store, an unborn branch, no checkout) answers undefined, and the caller asks git, so the answer is git's in every
// case this reads and exact in each: a ref is replaced by rename, so a read sees the old file or the new one.

const OBJECT_NAME = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

// Refs a linked worktree keeps for itself rather than in the common dir; everything else is shared.
const PER_WORKTREE = /^refs\/(?:bisect|worktree|rewritten)\//;

// One search over the bytes rather than a string per line: a repository every conversation branches from packs thousands
// of refs (344 KB here, 2026-12-22). Never read as text: a sha cut from a string is a V8 slice that keeps all of it, and
// callers keep a sha per repository per conversation, so 408 of them held 98 MB (2026-12-24).
const packedRef = async (commonDir: string, name: string): Promise<string | undefined> => {
    const packed = await readFile(join(commonDir, "packed-refs")).catch(undefinedIfMissing);
    const at = packed?.indexOf(` ${name}\n`) ?? -1;
    if (packed === undefined || at === -1) {
        return undefined;
    }
    const sha = packed.toString("latin1", packed.lastIndexOf("\n", at - 1) + 1, at);
    return OBJECT_NAME.test(sha) ? sha : undefined;
};

// A ref's sha in `store`: its loose file, else its packed-refs line; undefined where neither names an object outright.
const refIn = async (store: string, name: string): Promise<string | undefined> => {
    const loose = (await readFile(join(store, name), "utf8").catch(undefinedIfMissing))?.trim();
    if (loose !== undefined) {
        return OBJECT_NAME.test(loose) ? loose : undefined;
    }
    return packedRef(store, name);
};

/** A ref's sha off the files of the git dir `store`, a bare one's too; undefined where git must say. */
export const storeRefFromFiles = refIn;

/** HEAD's sha read off the checkout's files, or undefined where git must say (see above). */
export const headShaFromFiles = async (checkout: string): Promise<string | undefined> => {
    const gitDir = await gitDirOf(checkout);
    if (gitDir === undefined) {
        return undefined;
    }
    const head = (await readFile(join(gitDir, "HEAD"), "utf8").catch(undefinedIfMissing))?.trim();
    if (head === undefined) {
        return undefined;
    }
    if (OBJECT_NAME.test(head)) {
        return head;
    }
    const name = /^ref:\s*(refs\/\S+)$/.exec(head)?.[1];
    if (name === undefined) {
        return undefined;
    }
    return refIn(PER_WORKTREE.test(name) ? gitDir : await commonDirOf(gitDir), name);
};

/** A shared ref's sha (`refs/heads/…`, never a per-worktree one) off the repository's files, or undefined where git
 *  must say: a ref neither its loose file nor packed-refs holds is git's to look for, so an absence is never read here. */
export const refShaFromFiles = async (checkout: string, name: string): Promise<string | undefined> => {
    const gitDir = await gitDirOf(checkout);
    return gitDir === undefined || PER_WORKTREE.test(name) ? undefined : refIn(await commonDirOf(gitDir), name);
};

/** The branch HEAD names, off the checkout's files: none (`{}`) for a detached HEAD, the unborn branch for a repository
 *  with no commit, as `git branch --show-current` has both; undefined where git must say. */
export const headBranchFromFiles = async (checkout: string): Promise<{ readonly branch?: string } | undefined> => {
    const gitDir = await gitDirOf(checkout);
    if (gitDir === undefined) {
        return undefined;
    }
    // A HEAD kept as a symbolic link to its ref would read as the commit the ref holds: a detached one. The open itself
    // refuses the link (ELOOP), so none put there meanwhile is followed.
    const read = await readRegularFile(join(gitDir, "HEAD"), { follow: false }).catch((error: Error) => (errnoCode(error) === "ELOOP" ? undefined : undefinedIfMissing(error)));
    if (read === undefined) {
        return undefined;
    }
    const head = read.bytes.toString("utf8").trim();
    if (OBJECT_NAME.test(head)) {
        return {};
    }
    const branch = /^ref:\s*refs\/heads\/(\S+)$/.exec(head)?.[1];
    // What a reftable repository writes there for a git that does not know the format: its HEAD is in the table.
    return branch === undefined || branch === ".invalid" ? undefined : { branch };
};
