import { join } from "node:path";
import { sh, tempDir, write } from "../git.testing.js";
import { bornIfEmpty, isEmptyUnborn } from "./first-commit.js";

test("a clone of an empty remote is given an empty first commit on the remote's branch, which pushes as its first", async () => {
    const base = await tempDir();
    await sh(base, "init", "-q", "--bare", "--initial-branch=trunk", "remote.git");
    const clone = join(base, "app");
    await sh(base, "clone", "-q", "--separate-git-dir", join(base, "gits-app"), "remote.git", clone);
    expect(await isEmptyUnborn(clone)).toBe(true);
    expect(await bornIfEmpty(clone, "app")).toBe(true);
    expect(await sh(clone, "log", "--format=%s|%an|%D")).toBe("Start app|intentic|HEAD -> trunk");
    expect(await sh(clone, "ls-tree", "HEAD")).toBe("");
    // Asked again, a repo with a commit is left alone.
    expect(await bornIfEmpty(clone, "app")).toBe(false);
    await sh(clone, "push", "-q", "origin", "trunk");
    expect(await sh(join(base, "remote.git"), "log", "--format=%s", "trunk")).toBe("Start app");
});

test("a repo with files is not committed for the owner, and what is staged stays staged", async () => {
    const dir = await tempDir();
    await sh(dir, "init", "-q");
    await write(dir, { "draft.txt": "draft\n" });
    expect(await bornIfEmpty(dir, "drafts")).toBe(false);
    await expect(sh(dir, "rev-parse", "-q", "--verify", "HEAD")).rejects.toThrow();
    // Staged, then the file deleted: the folder is empty, so it is born, the staged entry not swept into the commit.
    await sh(dir, "add", "draft.txt");
    await write(dir, { "draft.txt": undefined });
    expect(await bornIfEmpty(dir, "drafts")).toBe(true);
    expect([await sh(dir, "ls-tree", "HEAD"), await sh(dir, "diff", "--cached", "--name-only")]).toEqual(["", "draft.txt"]);
    expect(await bornIfEmpty(join(dir, "missing"), "missing")).toBe(false);
});
