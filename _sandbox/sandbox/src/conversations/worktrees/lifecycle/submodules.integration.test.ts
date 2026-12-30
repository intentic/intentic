import { mkdir, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { convergeJoinedRepo, ensureRepoGitDirs } from "../../../git/remote/repo-git-dirs.js";
import { commitWorktreeRemainder } from "../../../git/remote/root-repo.js";
import { workspacePaths } from "../../../workspace/workspace.js";
import { isolatedAgent } from "../../registry/agents-store.testing.js";
import { landAgent } from "../../land/land.js";
import { syncConversation } from "../../land/sync.js";
import { commit, exec, logger, read, removeWorlds, sh, world, write } from "./submodules.testing.js";

afterEach(removeWorlds);

test("a conversation's checkout has the submodules the main folder has, with nothing asked of their server", async () => {
    const { ensure, app, lib } = await world();
    const c1 = await ensure("c1");
    expect(await read(c1.lib, "lib.ts")).toBe("lib.ts\n");
    expect(await read(c1.lib, "deep/deep.ts")).toBe("deep.ts\n");
    expect(await sh(c1.app, "status", "--porcelain")).toBe("");
    expect(await sh(c1.lib, "status", "--porcelain")).toBe("");
    // The branches and the server's address are the main folder's.
    expect(await sh(c1.lib, "remote", "get-url", "origin")).toBe(await sh(lib, "remote", "get-url", "origin"));
    expect(await sh(c1.lib, "rev-parse", "origin/main")).toBe(await sh(lib, "rev-parse", "origin/main"));
    // Set, git would write it again on every `git submodule update`, which a jail's read-only config refuses.
    await expect(sh(c1.lib, "config", "--local", "core.worktree")).rejects.toThrow();
    // What an agent runs out of habit neither fails nor reaches the main folder's.
    await sh(c1.app, "submodule", "update", "--init", "--recursive");
    expect(await sh(lib, "status", "--porcelain")).toBe("");
    expect(await sh(app, "status", "--porcelain")).toBe("");
});

test("the main folder's own submodules still work once its git dir has moved out of the workspace, and are repaired where they do not", async () => {
    const { work, historyRoot, ensure, app, lib } = await world();
    await ensure("c1");
    for (const dir of [app, lib, join(lib, "deep")]) {
        expect(await sh(dir, "status", "--porcelain")).toBe("");
        expect(await sh(dir, "rev-parse", "--show-toplevel")).toBe(await realpath(dir));
    }
    // As a sandbox that moved it before the repair existed has it.
    await writeFile(join(lib, ".git"), "gitdir: ../../.git/modules/libs/lib\n");
    await expect(sh(app, "status", "--porcelain")).rejects.toThrow();
    await ensureRepoGitDirs(workspacePaths(work), historyRoot, logger);
    expect(await sh(app, "status", "--porcelain")).toBe("");
    // A repo already moved is left alone.
    await convergeJoinedRepo(workspacePaths(work), historyRoot, logger, "app");
    expect(await sh(lib, "status", "--porcelain")).toBe("");
});

test("a submodule the main folder never fetched stays empty, as it is there", async () => {
    const { ensure } = await world({ withSubmodules: false });
    const c1 = await ensure("c1");
    expect(await readdir(c1.lib)).toEqual([]);
    expect(await sh(c1.app, "status", "--porcelain")).toBe("");
});

test("commits and open edits in a submodule outlive the checkout and are there again when the conversation is", async () => {
    const { ensure, worktrees, lib, historyRoot } = await world();
    const c1 = await ensure("c1");
    await write(c1.lib, "deep/more.ts", "deep commit\n");
    const deep = await commit(join(c1.lib, "deep"), "deep work");
    await write(c1.lib, "own.ts", "committed\n");
    const own = await commit(c1.lib, "own work");
    await write(c1.lib, "lib.ts", "edited\n");
    await write(c1.lib, "new.ts", "new\n");
    await write(c1.lib, ".env", "KEY=1\n");
    await worktrees.retire("c1", c1.repos, "T");
    await expect(readdir(c1.cwd)).rejects.toThrow();
    // Untouched by any of it.
    expect(await sh(lib, "status", "--porcelain")).toBe("");
    const kept = (await readdir(join(historyRoot, "trash"))).find((name) => name.startsWith(`${encodeURIComponent("app/libs/lib")}-c1-local-files-`));
    expect(await read(join(historyRoot, "trash", kept ?? ""), "files/.env")).toBe("KEY=1\n");

    const back = await ensure("c1", c1.repos);
    expect(await sh(back.lib, "rev-parse", "HEAD")).toBe(own);
    expect(await sh(join(back.lib, "deep"), "rev-parse", "HEAD")).toBe(deep);
    expect(await read(back.lib, "own.ts")).toBe("committed\n");
    expect((await sh(back.lib, "status", "--porcelain")).split("\n").map((line) => line.trim())).toEqual(["M lib.ts", "?? new.ts"]);
    // Handed back once: what is done from here is what counts.
    expect(await sh(lib, "for-each-ref", "refs/intentic/submodule/c1/left")).toBe("");
});

test("the main line moving a submodule is followed, and never taken back by the conversation", async () => {
    const { ensure, worktrees, app, lib, work } = await world();
    const c1 = await ensure("c1");
    const before = await sh(lib, "rev-parse", "HEAD");
    await write(lib, "lib.ts", "newer\n");
    const newer = await commit(lib, "newer");
    await commit(app, "take the newer lib");
    await write(c1.app, "work.ts", "work\n");
    await syncConversation(worktrees, "c1", c1.repos, "T");
    expect(await sh(c1.lib, "rev-parse", "HEAD")).toBe(newer);
    expect(await read(c1.lib, "lib.ts")).toBe("newer\n");
    // One that could not follow: the commit the main line records was never fetched into the main folder.
    await sh(app, "update-index", "--cacheinfo", `160000,${"1".repeat(40)},libs/lib`);
    await sh(app, "commit", "-q", "-m", "a commit nobody has here");
    await syncConversation(worktrees, "c1", c1.repos, "T");
    await write(c1.app, "work.ts", "more work\n");
    await commitWorktreeRemainder("app", c1.app, "capture", work);
    expect(await sh(c1.app, "rev-parse", "HEAD:libs/lib")).toBe("1".repeat(40));
    expect(before).not.toBe(newer);
});

test("a commit made in a submodule lands: the main folder's submodule stands on it, and the main line can record it", async () => {
    const { ensure, worktrees, app, lib } = await world();
    const c1 = await ensure("c1");
    const start = await sh(lib, "rev-parse", "HEAD");
    // As `git submodule update` leaves it, on no branch.
    await sh(lib, "checkout", "-q", "--detach");
    await write(c1.lib, "deep/more.ts", "deep\n");
    const deep = await commit(join(c1.lib, "deep"), "deep work");
    await write(c1.lib, "feature.ts", "feature\n");
    const made = await commit(c1.lib, "feature");
    await write(c1.app, "app.ts", "uses the feature\n");
    const outcome = await landAgent(worktrees, isolatedAgent(c1.repos), "check");
    expect(outcome).toMatchObject({ landed: true });
    expect(await sh(lib, "rev-parse", "HEAD")).toBe(made);
    expect(await read(lib, "feature.ts")).toBe("feature\n");
    // The one inside it with it, which git moves for nobody.
    expect(await sh(join(lib, "deep"), "rev-parse", "HEAD")).toBe(deep);
    expect(await sh(lib, "status", "--porcelain")).toBe("");
    expect((await sh(app, "status", "--porcelain")).split("\n").map((line) => line.trim())).toEqual(["M app.ts", "M libs/lib"]);
    await commit(app, "landed");
    expect(await sh(app, "rev-parse", "HEAD:libs/lib")).toBe(made);
    // Deleted for good, the conversation leaves the commit the main line records.
    await worktrees.remove("c1", c1.repos);
    expect(await sh(lib, "cat-file", "-t", made)).toBe("commit");
    expect(await sh(lib, "for-each-ref", "--format=%(refname)", "refs/intentic/submodule/c1/")).toBe(`refs/intentic/submodule/c1/${made}`);
    expect(start).not.toBe(made);
});

// A pointer's patch fits any tree, both ways: read off it, a measure called this landed with the submodule where it was.
test("a measure holds a submodule's commit until the main folder's submodule stands on it", async () => {
    const { ensure, worktrees, lib } = await world();
    const c1 = await ensure("c1");
    await write(c1.lib, "feature.ts", "feature\n");
    const made = await commit(c1.lib, "feature");
    const measure = () => landAgent(worktrees, isolatedAgent(c1.repos), "measure");
    expect(await measure()).toMatchObject({ landed: false, held: true });
    expect(await landAgent(worktrees, isolatedAgent(c1.repos), "check")).toMatchObject({ landed: true });
    expect(await sh(lib, "rev-parse", "HEAD")).toBe(made);
    expect(await measure()).toMatchObject({ landed: true });
});

test("a land says so where the main folder's submodule has gone another way", async () => {
    const { ensure, worktrees, lib } = await world();
    const c1 = await ensure("c1");
    await write(lib, "theirs.ts", "theirs\n");
    const theirs = await commit(lib, "theirs");
    await write(c1.lib, "ours.ts", "ours\n");
    await commit(c1.lib, "ours");
    const outcome = await landAgent(worktrees, isolatedAgent(c1.repos), "check");
    expect(outcome.landed).toBe(false);
    expect(outcome.conflicts?.flatMap(({ paths }) => paths.map(({ path }) => path))).toEqual(["libs/lib"]);
    expect(await sh(lib, "rev-parse", "HEAD")).toBe(theirs);
});

test("a folder a turn swapped for a link is never written through", async () => {
    const { ensure, work } = await world();
    const c1 = await ensure("c1");
    const outside = join(dirname(work), "outside");
    await mkdir(join(outside, "lib"), { recursive: true });
    await rm(join(c1.app, "libs"), { recursive: true });
    await exec("ln", ["-s", outside, join(c1.app, "libs")]);
    await ensure("c1", c1.repos);
    expect(await readdir(join(outside, "lib"))).toEqual([]);
});
