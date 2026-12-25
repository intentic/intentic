import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { observeGitCommands } from "@intentic/base/git";
import { createApp } from "../app.js";
import { clientFor, errorCode } from "../harness/route-client.testing.js";
import { services } from "../harness/route-services.testing.js";
import { linkLayoutOf } from "../workspace/layout/worktree-links.js";
import { workspacePaths } from "../workspace/workspace.js";
import { changedFiles } from "./changes/changes.js";
import { checkoutRef } from "./changes/changes-commits.js";
import { newRepo, sh, tempDir, write } from "./git.testing.js";
import { latchedMainBranch, MAIN_BRANCH_CONFIG } from "./main-line-lock.js";
import { createBranch } from "./ops/branches.js";

// The shared checkout stays on its main line (main-line-lock.ts): the routes that would move it refuse before writing,
// the scan names a checkout something moved anyway, and the way back puts it on its line. Real git on a real repo, since
// what is under test is where HEAD ends up.

const sharedRepo = async (): Promise<string> => {
    const root = await newRepo(await tempDir());
    await sh(root, "branch", "feature");
    return root;
};
const clientOn = (root: string, over: Parameters<typeof services>[0] = {}) =>
    clientFor(createApp(services({ workspace: workspacePaths(root), git: { ...services().git, checkoutRef, createBranch, changedFiles }, ...over })));
const headOf = (dir: string) => sh(dir, "symbolic-ref", "--short", "HEAD");

test("a checkout or a new branch off the main line is refused before anything moves; one onto it, and a branch only made, go through", async () => {
    const root = await sharedRepo();
    const client = clientOn(root);
    expect(await client.git.checkout({ repo: "root", ref: "feature" })).toMatchObject({ ok: false });
    expect(await errorCode(client.git.createBranchAt({ repo: "root", name: "topic", checkout: true }))).toBe("PRECONDITION_FAILED");
    expect([await headOf(root), await sh(root, "branch", "--list", "topic")]).toEqual(["main", ""]);
    // Latched where the shell's wrapper and the agent guard read it too.
    expect(await sh(root, "config", "--get", MAIN_BRANCH_CONFIG)).toBe("main");
    expect(await client.git.checkout({ repo: "root", ref: "main" })).toEqual({ ok: true });
    expect(await client.git.createBranchAt({ repo: "root", name: "topic" })).toEqual({ ok: true });
    expect([await headOf(root), await sh(root, "branch", "--list", "topic")]).toEqual(["main", "topic"]);

    // A line latched by hand is the one kept.
    await sh(root, "config", MAIN_BRANCH_CONFIG, "feature");
    await sh(root, "checkout", "-q", "feature");
    expect(await client.git.checkout({ repo: "root", ref: "main" })).toMatchObject({ ok: false });
    expect(await client.git.checkout({ repo: "root", ref: "feature" })).toEqual({ ok: true });
});

test("a clean checkout moved off its line anyway is named on the scan, and the way back returns it", async () => {
    const root = await sharedRepo();
    expect((await clientOn(root).git.changes()).repos).toEqual([]);
    await sh(root, "checkout", "-q", "feature");
    const client = clientOn(root);
    expect((await client.git.changes()).repos).toMatchObject([{ repo: "root", branch: "feature", mainBranch: "main" }]);
    expect(await client.git.returnToMainLine({ repo: "root" })).toEqual({ ok: true });
    expect(await headOf(root)).toBe("main");
    // Already there: nothing to do, and said as done.
    expect(await client.git.returnToMainLine({ repo: "root" })).toEqual({ ok: true });
});

// targowisko, 2026-11-11: the shared checkout linked into the home conversation's worktree record, and "Back to main"
// answered only git's "'main' is already used by worktree". The way back now undoes the link instead.
test("the way back undoes a shared checkout linked into a conversation's worktree record", async () => {
    const base = await tempDir();
    await mkdir(join(base, "gits"));
    const work = await newRepo(join(base, "work"), undefined, join(base, "gits", "root"));
    const home = join(base, "worktrees", "home");
    await sh(work, "worktree", "add", "-q", "-b", "agent/home", home);
    const admin = (await readFile(join(home, ".git"), "utf8")).replace(/^gitdir:\s*/u, "").trim();
    await write(admin, { gitdir: `${join(work, ".git")}\n` });
    await sh(work, "worktree", "repair");
    expect(await headOf(work)).toBe("agent/home");

    const client = clientOn(work, { agentWorktrees: { ...services().agentWorktrees, ...linkLayoutOf(work, join(base, "worktrees")) } });
    expect(await client.git.returnToMainLine({ repo: "root" })).toEqual({ ok: true });
    expect([await headOf(work), await headOf(home)]).toEqual(["main", "agent/home"]);
});

test("the way back detaches a conversation's checkout that took the main line, moving none of its files", async () => {
    const root = await sharedRepo();
    const copy = join(await tempDir(), "c1");
    await sh(root, "worktree", "add", "-q", "-b", "agent/c1", copy);
    await sh(root, "checkout", "-q", "feature");
    await sh(copy, "switch", "-q", "main");
    await write(copy, { "readme.md": "the agent's edit\n" });

    expect(await clientOn(root).git.returnToMainLine({ repo: "root" })).toEqual({ ok: true });
    expect(await headOf(root)).toBe("main");
    await expect(headOf(copy)).rejects.toThrow();
    expect(await readFile(join(copy, "readme.md"), "utf8")).toBe("the agent's edit\n");
});

test("the latched main line is read from git once per config file, and again after a hand edit", async () => {
    const dir = await sharedRepo();
    // The first ask latches `main` into config, which changes the file: the second reads it back once.
    await latchedMainBranch(dir);
    await latchedMainBranch(dir);
    let reads = 0;
    observeGitCommands((seen) => void (reads += seen.dir === dir ? 1 : 0));
    expect([await latchedMainBranch(dir), reads]).toEqual(["main", 0]);
    await sh(dir, "config", MAIN_BRANCH_CONFIG, "trunk");
    expect(await latchedMainBranch(dir)).toBe("trunk");
});
