import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WORKSPACE_ROOT } from "@intentic/constants";
import { type GitGuard, gitGuardOf, guardArgs } from "./jail-guard.js";

// What a whole-workspace jail pins and seals of git, read from a real tree; the kernel's answer to it is in
// conversations/worktrees/turn-sandbox.integration.test.ts.

let base: string;
let gits: string;
let checkout: string;
const root = WORKSPACE_ROOT;
let guard: GitGuard;

beforeAll(async () => {
    base = await mkdtemp(join(tmpdir(), "jail-guard-"));
    gits = join(base, "gits");
    checkout = join(base, "worktrees", "conv-1");
    const repo = join(gits, "root");
    for (const dir of [join(repo, "worktrees", "conv-1"), join(repo, "worktrees", "conv-2"), join(gits, "not-a-repo"), join(checkout, "a", "b"), join(checkout, "refs", "x")]) {
        await mkdir(dir, { recursive: true });
    }
    await writeFile(join(repo, "HEAD"), "ref: refs/heads/main\n");
    await writeFile(join(repo, "config"), "[core]\n");
    for (const name of ["conv-1", "conv-2"]) {
        await writeFile(join(repo, "worktrees", name, "HEAD"), "ref: refs/heads/x\n");
        await writeFile(join(repo, "worktrees", name, "commondir"), "../..\n");
        await writeFile(join(repo, "worktrees", name, "gitdir"), `${base}/${name}/.git\n`);
    }
    await writeFile(join(checkout, ".git"), `gitdir: ${join(repo, "worktrees", "conv-1")}\n`);
    await writeFile(join(checkout, "a", "b", ".git"), `gitdir: ${repo}\n`);
    await writeFile(join(checkout, "refs", "x", ".git"), `gitdir: ${repo}\n`);
    guard = await gitGuardOf({ gits, checkout, root, pointers: ["", "a/b", "refs/x"] });
});

afterAll(async () => {
    await rm(base, { recursive: true, force: true });
});

test("a git dir is readied first: hooks, an empty config.worktree, and a commondir naming itself", async () => {
    const repo = join(gits, "root");
    expect(await readFile(join(repo, "commondir"), "utf8")).toBe(".\n");
    expect(await readFile(join(repo, "config.worktree"), "utf8")).toBe("");
    expect(await readFile(join(repo, "config"), "utf8")).toBe("[core]\n");
    expect((await stat(join(repo, "hooks"))).isDirectory()).toBe(true);
    // Only this checkout's own admin dir is opened again, so only it is readied.
    expect(await readFile(join(repo, "worktrees", "conv-1", "config.worktree"), "utf8")).toBe("");
    await expect(stat(join(repo, "worktrees", "conv-2", "config.worktree"))).rejects.toThrow();
    await expect(stat(join(gits, "not-a-repo", "commondir"))).rejects.toThrow();
});

test("each git dir is pinned with its control files and other checkouts sealed, and this checkout's admin dir opened again", () => {
    const repo = join(gits, "root");
    const admin = join(repo, "worktrees", "conv-1");
    expect(guard.gits.map(({ kind, target }) => [kind, target])).toEqual([
        ["pin", repo],
        ["seal", join(repo, "config")],
        ["seal", join(repo, "config.worktree")],
        ["seal", join(repo, "commondir")],
        ["seal", join(repo, "hooks")],
        ["seal", join(repo, "worktrees")],
        ["pin", admin],
        ["seal", join(admin, "commondir")],
        ["seal", join(admin, "gitdir")],
        ["seal", join(admin, "config.worktree")],
    ]);
});

test("the checkout pins every folder on the way to a pointer and seals each pointer, the shelf left out", () => {
    expect(guard.checkout).toEqual([
        { kind: "pin", source: join(checkout, "a"), target: "/work/a" },
        { kind: "pin", source: join(checkout, "a", "b"), target: "/work/a/b" },
        { kind: "seal", source: join(checkout, ".git"), target: "/work/.git" },
        { kind: "seal", source: join(checkout, "a", "b", ".git"), target: "/work/a/b/.git" },
    ]);
    expect(guardArgs(guard.checkout.slice(0, 1))).toEqual(["--bind", join(checkout, "a"), "/work/a"]);
    expect(guardArgs(guard.checkout.slice(2, 3))).toEqual(["--ro-bind", join(checkout, ".git"), "/work/.git"]);
});
