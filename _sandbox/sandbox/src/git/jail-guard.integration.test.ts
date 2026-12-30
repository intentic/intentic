import { mkdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { tempDir, write } from "./git.testing.js";
import { gitGuardOf, guardArgs } from "./jail-guard.js";

// What a whole-workspace jail pins and seals of git, read from a real tree; the kernel's answer to it is in
// conversations/worktrees/turn-sandbox.integration.test.ts.
test("a git dir is readied, then its control files and other checkouts sealed, this checkout's admin dir opened again, and every pointer sealed under pinned folders", async () => {
    const base = await tempDir();
    const gits = join(base, "gits");
    const repo = join(gits, "root");
    const checkout = join(base, "worktrees", "conv-1");
    const admin = join(repo, "worktrees", "conv-1");
    await mkdir(join(gits, "not-a-repo"), { recursive: true });
    await write(repo, { HEAD: "ref: refs/heads/main\n", config: "[core]\n" });
    for (const name of ["conv-1", "conv-2"]) {
        await write(join(repo, "worktrees", name), { HEAD: "ref: refs/heads/x\n", commondir: "../..\n", gitdir: `${base}/${name}/.git\n` });
    }
    await write(checkout, { ".git": `gitdir: ${admin}\n`, "a/b/.git": `gitdir: ${repo}\n`, "refs/x/.git": `gitdir: ${repo}\n` });

    const guard = await gitGuardOf({ gits, checkout, root: "/work", pointers: ["", "a/b", "refs/x"] });
    expect(await Promise.all(["commondir", "config.worktree", "config"].map((name) => readFile(join(repo, name), "utf8")))).toEqual([".\n", "", "[core]\n"]);
    expect(await readFile(join(admin, "config.worktree"), "utf8")).toBe("");
    await expect(stat(join(repo, "worktrees", "conv-2", "config.worktree"))).rejects.toThrow();
    await expect(stat(join(gits, "not-a-repo", "commondir"))).rejects.toThrow();
    await expect(stat(join(gits, "not-a-repo", "modules"))).rejects.toThrow();
    expect(guard.gits.map(({ kind, target }) => [kind, target])).toEqual([
        ["pin", repo],
        ...["config", "config.worktree", "commondir", "hooks", "worktrees", "modules"].map((name) => ["seal", join(repo, name)]),
        ["pin", admin],
        ...["commondir", "gitdir", "config.worktree"].map((name) => ["seal", join(admin, name)]),
    ]);
    // The reference shelf is left out.
    expect(guardArgs(guard.checkout)).toEqual([
        "--bind", join(checkout, "a"), "/work/a",
        "--bind", join(checkout, "a", "b"), "/work/a/b",
        "--ro-bind", join(checkout, ".git"), "/work/.git",
        "--ro-bind", join(checkout, "a", "b", ".git"), "/work/a/b/.git",
    ]);
});
