import { join } from "node:path";
import { commit, newRepo, sh, tempDir, write } from "../git.testing.js";
import { abortOperation, operationInProgress } from "./operation.js";

// Over real halted repos: this reads git's own on-disk markers, and a fixture built from what this code expects would
// only confirm itself.

// A repo with two branches that changed the SAME line, so merging or picking across them conflicts.
const conflicting = async (): Promise<string> => {
    const dir = await newRepo(await tempDir(), { "a.txt": "base\n" });
    await sh(dir, "checkout", "-q", "-b", "other");
    await commit(dir, { "a.txt": "theirs\n" });
    await sh(dir, "checkout", "-q", "main");
    await commit(dir, { "a.txt": "ours\n" });
    await commit(dir, { "a.txt": "ours again\n" });
    return dir;
};
const halt = (dir: string, ...args: string[]) => expect(sh(dir, ...args)).rejects.toThrow();

test("each halted operation is named, and its abort ends it", async () => {
    const dir = await conflicting();
    // A rebase that stops on a conflict also writes MERGE_HEAD, which must not offer the wrong abort.
    for (const [operation, target] of [["merge", "other"], ["cherry-pick", "other"], ["revert", "HEAD~1"], ["rebase", "other"]] as const) {
        expect(await operationInProgress(dir)).toBeUndefined();
        await halt(dir, operation, target);
        expect(await operationInProgress(dir)).toBe(operation);
        await abortOperation(dir, operation);
    }
    expect(await operationInProgress(dir)).toBeUndefined();
    // `git am` shares the rebase-apply directory with rebase, but `rebase --abort` can't end an `am`.
    await write(dir, { ".git/one.patch": `${await sh(dir, "format-patch", "-1", "other", "--stdout")}\n` });
    await halt(dir, "am", ".git/one.patch");
    expect(await sh(dir, "status")).toContain("am session");
    expect(await operationInProgress(dir)).toBeUndefined();
});

// Committing a resolved pick by hand clears CHERRY_PICK_HEAD but leaves the rest of the sequence queued.
test.each(["cherry-pick", "revert"] as const)("a %s with more still queued is reported after its marker is cleared", async (operation) => {
    const dir = await conflicting();
    await halt(dir, operation, ...(operation === "revert" ? ["HEAD~1", "HEAD"] : ["other", "HEAD~1"]));
    await commit(dir, { "a.txt": "resolved\n" });
    expect(await operationInProgress(dir)).toBe(operation);
});

// A linked worktree's `.git` is a pointer file; the markers live in the per-worktree admin dir it names.
test("a linked worktree reports its own halted state, and a folder that is no repository none", async () => {
    const dir = await conflicting();
    const linked = join(await tempDir(), "linked");
    await sh(dir, "worktree", "add", "-q", linked, "other");
    await halt(linked, "merge", "main");
    expect(await operationInProgress(linked)).toBe("merge");
    expect(await operationInProgress(dir)).toBeUndefined();
    expect(await operationInProgress(await tempDir())).toBeUndefined();
});
